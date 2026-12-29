import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { run } from '../lib/exec.ts';
import { probeStartTime } from '../lib/ffmpeg.ts';
import { classify, findGearsMatches, GEARS_OCR_FILTER, looksLikeGears, type FrameRead, type StateFrame } from '../lib/gears.ts';
import { ocrKeyframes } from '../lib/keyframe-ocr.ts';
import {
  classifyWz, findWarzoneMatches, looksLikeWarzone, placementFromLabel, placeLabel, readEndBanner, RESULT_LOOKBACK_SEC, RESULT_OCR_FILTER, resultFromBanner,
  secondBySquadsLeft, SQUADS_OCR_FILTER, WARZONE_OCR_FILTER, type WzFrame,
} from '../lib/warzone.ts';
import { sessionDir, setStage, writeManifest } from '../manifest.ts';
import type { GameId, PipelineConfig, Segment, SessionManifest } from '../types.ts';

/**
 * Splits a session into matches.
 *
 * The game comes from the session title (config.games titleMatch). The streamer renames the Twitch title
 * when the game changes, and a title can be fixed in the manifest before segmenting.
 * Gears E-Day: Horde Siege rounds (src/lib/gears.ts). Warzone: battle royale matches (src/lib/warzone.ts).
 *
 * Steps, each resumable:
 * 1. Extract every keyframe (Twitch puts one every 2s) as a stacked OCR crop, in 10 minute chunks.
 * 2. OCR each crop with tesseract. The crop is deleted once its text is saved.
 * 3. Classify frames and pair match starts and ends.
 *
 * The stage watches its own time budget and returns 'partial' before the shell cap,
 * so the caller just runs it again.
 */

const CHUNK_SEC = 600;
const OCR_PARALLEL = 3;
const BUDGET_SEC = Number(process.env.GNP_BUDGET_SEC ?? 150);

interface ChunkIndex {
  frames: { file: string; t: number }[];
}

async function exists(p: string): Promise<boolean> {
  try {
    await stat(p);
    return true;
  } catch {
    return false;
  }
}

/** Extracts one chunk of keyframes. Writes `<chunk>.json` last, so an interrupted chunk is redone. */
async function extractChunk(src: string, dir: string, chunkStart: number, startTime: number): Promise<void> {
  const index = path.join(dir, `${chunkStart}.json`);
  if (await exists(index)) return;
  const frameDir = path.join(dir, String(chunkStart));
  await rm(frameDir, { recursive: true, force: true });
  await mkdir(frameDir, { recursive: true });
  const { stderr } = await run('ffmpeg', [
    '-hide_banner', '-v', 'info', '-skip_frame', 'nokey', '-ss', String(chunkStart), '-t', String(CHUNK_SEC + 1),
    '-copyts', '-i', src, '-an', '-filter_complex', `showinfo,scale=1280:720,${GEARS_OCR_FILTER}`, '-vsync', '0',
    path.join(frameDir, '%d.png'),
  ]);
  const frames: ChunkIndex['frames'] = [];
  for (const line of stderr.split('\n')) {
    const m = line.match(/Parsed_showinfo.*\bn:\s*(\d+).*\bpts_time:([\d.]+)/);
    if (!m) continue;
    const t = Number(m[2]) - startTime;
    if (t < chunkStart - 1 || t >= chunkStart + CHUNK_SEC) continue;
    frames.push({ file: path.join(String(chunkStart), `${Number(m[1]) + 1}.png`), t: Math.round(t * 1000) / 1000 });
  }
  await writeFile(index, JSON.stringify({ frames } satisfies ChunkIndex));
}

/** OCRs one crop into `<name>.txt`, then deletes the crop. */
async function ocrOne(dir: string, file: string): Promise<void> {
  const png = path.join(dir, file);
  const base = png.replace(/\.png$/, '');
  if (await exists(`${base}.txt`)) return;
  await run('tesseract', [png, `${base}.tmp`, '--psm', '6'], { env: { OMP_THREAD_LIMIT: '1' } });
  await rename(`${base}.tmp.txt`, `${base}.txt`);
  await rm(png, { force: true });
}

/** Game from the session title. 'unknown' when nothing matches: the generic path below handles it. */
export function detectGame(config: PipelineConfig, title: string): GameId {
  const t = title.toLowerCase();
  for (const [id, g] of Object.entries(config.games)) {
    if (g.titleMatch.some((w) => t.includes(w.toLowerCase()))) return id as GameId;
  }
  return 'unknown';
}

/**
 * Games with no detector. Segments come from `segments.json` in the session folder when it exists
 * (an array of { start, end, label? } in seconds, written by Claude after looking at `sheet` output).
 * Without that file the whole VOD is one segment, so the pipeline still runs end to end.
 */
async function segmentGeneric(config: PipelineConfig, m: SessionManifest): Promise<Segment[]> {
  const file = path.join(sessionDir(config.dataDir, m.vodId), 'segments.json');
  let given: { start: number; end: number; label?: string }[] | undefined;
  try {
    given = JSON.parse(await readFile(file, 'utf8'));
  } catch {}
  const list = given?.length ? given : [{ start: 0, end: m.durationSec ?? 0, label: m.title }];
  return list
    .filter((s) => s.end > s.start)
    .sort((a, b) => a.start - b.start)
    .map((s, i) => ({ index: i, game: 'unknown' as const, kind: 'match' as const, start: s.start, end: s.end, ...(s.label ? { label: s.label } : {}) }));
}

/** Warzone: OCR every keyframe of the whole VOD with the Warzone crops, then pair plane and end screen. */
async function segmentWarzone(config: PipelineConfig, m: SessionManifest, deadline: number): Promise<void | 'partial'> {
  const dir = path.join(sessionDir(config.dataDir, m.vodId), 'samples');
  const reads = await ocrKeyframes({
    src: m.sourceFile!,
    dir: path.join(dir, 'ocr'),
    startTime: await probeStartTime(m.sourceFile!),
    ranges: [{ start: 0, end: m.durationSec ?? 0 }],
    filter: WARZONE_OCR_FILTER,
    psm: 11,
    deadline,
  });
  if (reads === 'partial') return 'partial';
  const frames: WzFrame[] = reads.map((r) => ({ ...r, state: classifyWz(r.text) }));
  await writeFile(path.join(dir, 'states.json'), JSON.stringify(frames, null, 1));
  if (!looksLikeWarzone(frames)) {
    throw new Error('segment: title says Warzone but no plane or end screen was found. Check the title or the footage.');
  }
  const segments = findWarzoneMatches(frames);
  const startTime = await probeStartTime(m.sourceFile!);
  const label = (p: number | undefined) => `Casual Battle Royale: ${placeLabel(p)}`;

  // The result banner is stylised and the stacked OCR often misses it, so read it again on its own around every match end.
  const banner = await ocrKeyframes({
    src: m.sourceFile!,
    dir: path.join(dir, 'result'),
    startTime,
    ranges: segments.map((s) => ({ start: Math.max(s.start, s.end - RESULT_LOOKBACK_SEC), end: s.end + 2 })),
    filter: RESULT_OCR_FILTER,
    psm: 6,
    deadline,
  });
  if (banner === 'partial') return 'partial';
  const enemyWon: { seg: (typeof segments)[number]; t: number }[] = [];
  for (const seg of segments) {
    const r = resultFromBanner(banner, seg.end);
    if (!r) continue;
    seg.resultAt = r.t;
    if (r.place !== undefined) seg.label = label(r.place);
    else if (placementFromLabel(seg.label) === undefined) enemyWon.push({ seg, t: r.t });
  }

  // ENEMY VICTORY hides our place. The squads left counter settles whether we were the last ones standing against them.
  if (enemyWon.length) {
    const squads = await ocrKeyframes({
      src: m.sourceFile!,
      dir: path.join(dir, 'squads'),
      startTime,
      ranges: enemyWon.map((e) => ({ start: Math.max(0, e.t - 20), end: e.t })),
      filter: SQUADS_OCR_FILTER,
      psm: 7,
      tessArgs: ['-c', 'tessedit_char_whitelist=0123456789'],
      deadline,
    });
    if (squads === 'partial') return 'partial';
    for (const { seg, t } of enemyWon) seg.label = label(secondBySquadsLeft(squads, t) ? 2 : undefined);
  }

  // Still nothing: the match summary and after action report, at full resolution. A "left early" match gets a longer
  // look back, since its end is the lobby. Slow, so each answer is saved and the budget is checked in between.
  const cacheFile = path.join(dir, 'end-banners.json');
  let cache: Record<string, number | null> = {};
  try {
    cache = JSON.parse(await readFile(cacheFile, 'utf8'));
  } catch {}
  for (const seg of segments) {
    if (placementFromLabel(seg.label) !== undefined || enemyWon.some((e) => e.seg === seg)) continue;
    const key = String(Math.round(seg.end));
    if (!(key in cache)) {
      if (Date.now() > deadline - 45_000) return 'partial';
      const early = /\(left early\)$/.test(seg.label ?? '');
      cache[key] = (await readEndBanner(m.sourceFile!, seg.end, path.join(dir, 'banner'), early ? { back: 60, step: 4, count: 16 } : undefined)) ?? null;
      await writeFile(cacheFile, JSON.stringify(cache));
    }
    if (cache[key] !== null) seg.label = label(cache[key]);
  }
  m.segments = segments;
}

export async function segment(config: PipelineConfig, m: SessionManifest): Promise<void | 'partial'> {
  if (!m.sourceFile) throw new Error('segment: no source file, run fetch first');
  // GNP_DEADLINE comes from `run`, which chains stages inside one shell call.
  const deadline = Math.min(Date.now() + BUDGET_SEC * 1000, Number(process.env.GNP_DEADLINE ?? Infinity));
  const dir = path.join(sessionDir(config.dataDir, m.vodId), 'samples', 'ocr');
  await mkdir(dir, { recursive: true });
  setStage(m, 'segment', 'running');
  await writeManifest(config.dataDir, m);

  try {
    if (detectGame(config, m.title) === 'unknown') {
      m.segments = await segmentGeneric(config, m);
      setStage(m, 'segment', 'done');
      return;
    }
    if (detectGame(config, m.title) === 'warzone') {
      const r = await segmentWarzone(config, m, deadline);
      if (r === 'partial') return 'partial';
      setStage(m, 'segment', 'done');
      return;
    }
    const startTime = await probeStartTime(m.sourceFile);
    const duration = m.durationSec ?? 0;

    for (let c = 0; c < duration; c += CHUNK_SEC) {
      if (Date.now() > deadline) return 'partial';
      await extractChunk(m.sourceFile, dir, c, startTime);
    }

    const all: { file: string; t: number }[] = [];
    for (const name of (await readdir(dir)).filter((n) => n.endsWith('.json'))) {
      const idx = JSON.parse(await readFile(path.join(dir, name), 'utf8')) as ChunkIndex;
      all.push(...idx.frames);
    }
    all.sort((a, b) => a.t - b.t);

    const todo: string[] = [];
    for (const f of all) if (!(await exists(path.join(dir, f.file.replace(/\.png$/, '.txt'))))) todo.push(f.file);
    let next = 0;
    let stopped = false;
    const worker = async () => {
      while (next < todo.length) {
        if (Date.now() > deadline) {
          stopped = true;
          return;
        }
        const file = todo[next++]!;
        await ocrOne(dir, file);
      }
    };
    await Promise.all(Array.from({ length: OCR_PARALLEL }, worker));
    if (stopped) {
      const left = todo.length - next;
      console.log(`segment: OCR ${all.length - left}/${all.length} frames`);
      return 'partial';
    }

    const reads: FrameRead[] = [];
    for (const f of all) {
      const text = await readFile(path.join(dir, f.file.replace(/\.png$/, '.txt')), 'utf8');
      reads.push({ t: f.t, text: text.replace(/\s+/g, ' ').trim() });
    }
    const frames: StateFrame[] = reads.map((r) => ({ ...r, state: classify(r.text) }));
    await writeFile(path.join(dir, '..', 'states.json'), JSON.stringify(frames, null, 1));

    if (!looksLikeGears(frames)) {
      throw new Error('segment: no Gears markers found. Check the session title against config.games titleMatch.');
    }
    m.segments = findGearsMatches(frames);
    setStage(m, 'segment', 'done');
  } catch (err) {
    setStage(m, 'segment', 'failed', String(err));
    throw err;
  } finally {
    if (m.stages.segment.status === 'running') m.stages.segment.updatedAt = new Date().toISOString();
    await writeManifest(config.dataDir, m);
  }
}
