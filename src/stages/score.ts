import { readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { run } from '../lib/exec.ts';
import { probeStartTime } from '../lib/ffmpeg.ts';
import { dedupeRibbons, parseRibbon, RIBBON_OCR_FILTER, ribbonHighlights, type Ribbon } from '../lib/gears-ribbons.ts';
import { ocrKeyframes } from '../lib/keyframe-ocr.ts';
import {
  dedupeEvents, KILLS_OCR_FILTER, KILLS_TESS_ARGS, parseEvents, WARZONE_OCR_FILTER, warzoneHighlights, type AudioScorer,
} from '../lib/warzone.ts';
import { killTimeline, medalEvents, readKillCards } from '../lib/warzone-cards.ts';
import { sessionDir, setStage, writeManifest } from '../manifest.ts';
import type { PipelineConfig, SessionManifest } from '../types.ts';

/**
 * Finds highlight moments inside matches.
 *
 * Warzone: the kill cards ("5TH KILL") and medals ("TRIPLE KILL") bottom center, the kill counter (top right) for kills between cards, the player's popups (ENEMY DOWNED, SQUAD WIPED,
 * ELIMINATION, HEADSHOT, vehicle kills) from the segment OCR, audio spikes next to kills for explosive kills,
 * and a run-up candidate for a win or 2nd place. See src/lib/warzone.ts.
 *
 * Gears signals: ribbons (bottom right, OCR at every keyframe) and game audio loudness.
 * There is no voice audio. The red cog in the middle of the screen means the player went down,
 * so it is not a highlight signal.
 *
 * Results go to m.highlights, best first. Claude reviews the top ones before render.
 */

const BUDGET_SEC = Number(process.env.GNP_BUDGET_SEC ?? 150);
const KEEP_PER_MATCH = 6;

/** Best moments within each match, so every match has enough to pick Shorts from. Result stays best first. */
function keepPerMatch<T extends { score: number; segmentIndex?: number }>(list: T[]): T[] {
  const seen = new Map<number, number>();
  return [...list]
    .sort((a, b) => b.score - a.score)
    .filter((h) => {
      const k = h.segmentIndex ?? -1;
      const n = seen.get(k) ?? 0;
      seen.set(k, n + 1);
      return n < KEEP_PER_MATCH;
    });
}

/** RMS level of game audio every half second, cached to rms.json. */
async function loudnessTrack(src: string, file: string): Promise<{ t: number; db: number }[]> {
  try {
    await stat(file);
    return JSON.parse(await readFile(file, 'utf8'));
  } catch {}
  const tmp = `${file}.txt`;
  await run('ffmpeg', [
    '-v', 'error', '-i', src, '-vn', '-af',
    `aresample=8000,asetnsamples=4000,astats=metadata=1:reset=1,ametadata=print:key=lavfi.astats.Overall.RMS_level:file=${tmp}`,
    '-f', 'null', '-',
  ]);
  const track: { t: number; db: number }[] = [];
  let t = 0;
  for (const line of (await readFile(tmp, 'utf8')).split('\n')) {
    const tm = line.match(/pts_time:([\d.]+)/);
    if (tm) t = Number(tm[1]);
    const dm = line.match(/RMS_level=(-?[\d.]+|-inf)/);
    if (dm) track.push({ t, db: dm[1] === '-inf' ? -100 : Number(dm[1]) });
  }
  await writeFile(file, JSON.stringify(track));
  return track;
}

/** Loudness plus explosion-like spikes: a half second in the top 1.5% of the matches' levels. */
function audioScorer(track: { t: number; db: number }[], ranges: { start: number; end: number }[]): AudioScorer {
  const loudness = loudnessScorer(track, ranges);
  const levels = track.filter((p) => ranges.some((r) => p.t >= r.start && p.t <= r.end)).map((p) => p.db).sort((a, b) => a - b);
  const threshold = levels[Math.floor(levels.length * 0.985)] ?? 0;
  return {
    loudness,
    spike: (start, end) => track.some((p) => p.t >= start && p.t <= end && p.db >= threshold),
  };
}

async function scoreWarzone(m: SessionManifest, dir: string, deadline: number): Promise<void | 'partial'> {
  const src = m.sourceFile!;
  const startTime = await probeStartTime(src);
  const ranges = m.segments.map((s) => ({ start: s.start, end: s.end }));
  // Same crops and folder as segment, so this only reads the saved text.
  const popups = await ocrKeyframes({
    src, dir: path.join(dir, 'ocr'), startTime, ranges: [{ start: 0, end: m.durationSec ?? 0 }], filter: WARZONE_OCR_FILTER, psm: 11, deadline,
  });
  if (popups === 'partial') return 'partial';
  const counter = await ocrKeyframes({
    src, dir: path.join(dir, 'kills'), startTime, ranges, filter: KILLS_OCR_FILTER, psm: 7, tessArgs: KILLS_TESS_ARGS, deadline,
  });
  if (counter === 'partial') return 'partial';

  const cards = await readKillCards(src, path.join(dir, 'cards'), startTime, ranges, deadline);
  if (cards === 'partial') return 'partial';

  // While spectating or in a killcam the counter shows someone else's kills.
  const notUs = new Set(popups.filter((p) => /SPECTAT|KILLCAM|FINAL\s*KILL/i.test(p.text)).map((p) => Math.round(p.t)));
  const own = counter.filter((r) => !notUs.has(Math.round(r.t)));
  const events = [...killTimeline(cards, own, m.segments), ...medalEvents(cards), ...dedupeEvents(popups.flatMap(parseEvents))].sort((a, b) => a.t - b.t);
  await writeFile(path.join(dir, 'events.json'), JSON.stringify(events, null, 1));
  const track = await loudnessTrack(src, path.join(dir, 'rms.json'));
  m.highlights = keepPerMatch(warzoneHighlights(events, m.segments, audioScorer(track, ranges)));
}

/** How far a window's average level sits above the matches' median, in standard deviations, floored at 0. */
function loudnessScorer(track: { t: number; db: number }[], ranges: { start: number; end: number }[]) {
  const inMatches = track.filter((p) => ranges.some((r) => p.t >= r.start && p.t <= r.end)).map((p) => p.db);
  const sorted = [...inMatches].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)] ?? -30;
  const mean = inMatches.reduce((s, v) => s + v, 0) / Math.max(inMatches.length, 1);
  const sd = Math.sqrt(inMatches.reduce((s, v) => s + (v - mean) ** 2, 0) / Math.max(inMatches.length, 1)) || 1;
  return (start: number, end: number) => {
    const w = track.filter((p) => p.t >= start && p.t <= end).map((p) => p.db);
    if (!w.length) return 0;
    const avg = w.reduce((s, v) => s + v, 0) / w.length;
    return Math.max(0, (avg - median) / sd);
  };
}

/** Games with no detector: the loudest stretches inside each segment, best first. */
async function scoreGeneric(config: PipelineConfig, m: SessionManifest, dir: string): Promise<void> {
  const src = m.sourceFile!;
  const ranges = m.segments.map((s) => ({ start: s.start, end: s.end }));
  const scorer = loudnessScorer(await loudnessTrack(src, path.join(dir, 'rms.json')), ranges);
  const len = Math.min(45, config.shorts.maxSeconds);
  const windows: { start: number; end: number; score: number; segmentIndex: number }[] = [];
  for (const s of m.segments) {
    for (let t = s.start; t + len <= s.end; t += 15) windows.push({ start: t, end: t + len, score: scorer(t, t + len), segmentIndex: s.index });
  }
  windows.sort((a, b) => b.score - a.score);
  const kept: typeof windows = [];
  for (const w of windows) {
    if (kept.filter((k) => k.segmentIndex === w.segmentIndex).length >= KEEP_PER_MATCH) continue;
    if (kept.some((k) => Math.abs(k.start - w.start) < len)) continue;
    kept.push(w);
  }
  m.highlights = kept.map((w) => ({
    start: w.start, end: w.end, score: Math.round(w.score * 100) / 100, reasons: ['loud stretch, no detector for this game'], segmentIndex: w.segmentIndex,
  }));
}

export async function score(config: PipelineConfig, m: SessionManifest): Promise<void | 'partial'> {
  if (!m.sourceFile) throw new Error('score: no source file, run fetch first');
  if (m.stages.segment.status !== 'done') throw new Error('score: run segment first');
  const warzone = m.segments.length > 0 && m.segments.every((s) => s.game === 'warzone');
  const generic = m.segments.length > 0 && m.segments.every((s) => s.game === 'unknown');
  if (!warzone && !generic && m.segments.some((s) => s.game !== 'gears-e-day')) throw new Error('score: one game per session');
  // GNP_DEADLINE comes from `run`, which chains stages inside one shell call.
  const deadline = Math.min(Date.now() + BUDGET_SEC * 1000, Number(process.env.GNP_DEADLINE ?? Infinity));
  const dir = path.join(sessionDir(config.dataDir, m.vodId), 'samples');
  setStage(m, 'score', 'running');
  await writeManifest(config.dataDir, m);

  try {
    if (generic) {
      await scoreGeneric(config, m, dir);
      setStage(m, 'score', 'done');
      return;
    }
    if (warzone) {
      if ((await scoreWarzone(m, dir, deadline)) === 'partial') return 'partial';
      setStage(m, 'score', 'done');
      return;
    }
    const ranges = m.segments.map((s) => ({ start: s.start, end: s.end }));
    const reads = await ocrKeyframes({
      src: m.sourceFile,
      dir: path.join(dir, 'ribbons'),
      startTime: await probeStartTime(m.sourceFile),
      ranges,
      filter: RIBBON_OCR_FILTER,
      psm: 11,
      deadline,
    });
    if (reads === 'partial') return 'partial';

    const ribbons = dedupeRibbons(reads.map(parseRibbon).filter((r): r is Ribbon => !!r));
    await writeFile(path.join(dir, 'ribbons.json'), JSON.stringify(ribbons, null, 1));
    const track = await loudnessTrack(m.sourceFile, path.join(dir, 'rms.json'));
    m.highlights = keepPerMatch(ribbonHighlights(ribbons, m.segments, loudnessScorer(track, ranges)));
    setStage(m, 'score', 'done');
  } catch (err) {
    setStage(m, 'score', 'failed', String(err));
    throw err;
  } finally {
    await writeManifest(config.dataDir, m);
  }
}
