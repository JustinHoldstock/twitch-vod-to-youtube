import { copyFile, mkdir, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { run } from '../lib/exec.ts';
import { sessionDir, writeManifest } from '../manifest.ts';
import type { Highlight, OutputItem, PipelineConfig, SessionManifest } from '../types.ts';

/**
 * Helpers for the judgment steps, so a session spends its time looking and deciding
 * instead of hand-building ffmpeg commands.
 *
 *   candidates  one contact sheet per match of the top highlight candidates, one row per candidate
 *   pick        flag chosen candidates as Shorts (optionally with a new window)
 *   copy        draft titles and descriptions into the manifest for the creator to edit
 *   uploadFolder  folder of clearly named links plus upload.json for the Studio helper
 */

const FRAMES_PER_ROW = 8;
const TWITCH = 'twitch.tv/';

/** The top candidates inside each match, match by match. Only moments with a kill the clip can hold are candidates (Warzone). */
function candidateList(m: SessionManifest, perMatch: number): { idx: number; h: Highlight }[] {
  const all = m.highlights.map((h, idx) => ({ idx, h }));
  return m.segments.flatMap((seg) =>
    all.filter((c) => c.h.segmentIndex === seg.index && (c.h.killEvidence === undefined || c.h.killEvidence > 0)).slice(0, perMatch),
  );
}

/** Where to sample frames: tight around the kills when they are dated, so the kill is on the sheet. Else the whole window. */
function frameSpan(h: Highlight): [number, number] {
  if (h.focus) {
    const a = Math.max(h.start, h.focus[0] - 3);
    const b = Math.min(h.end, h.focus[1] + 3);
    if (b - a >= 6 && b - a <= 30) return [a, b];
  }
  return [h.start, h.end];
}

/**
 * One sheet per match (samples/candidates-m<N>.jpg), one row of 8 frames per candidate in table order.
 * Frames sit around the kills, so the sheet shows whether the kill is on screen.
 */
export async function candidates(config: PipelineConfig, m: SessionManifest, perMatch = 6): Promise<void> {
  if (!m.sourceFile) throw new Error('candidates: no source file');
  if (m.stages.score.status !== 'done') throw new Error('candidates: run score first');
  const base = path.join(sessionDir(config.dataDir, m.vodId), 'samples');
  const dir = path.join(base, 'candidates');
  await rm(dir, { recursive: true, force: true });
  await mkdir(dir, { recursive: true });
  for (const name of await readdir(base)) if (/^candidates(-m\d+)?\.jpg$/.test(name)) await rm(path.join(base, name));
  const list = candidateList(m, perMatch);
  const sheets = new Map<number, string[]>();
  for (const [r, { h }] of list.entries()) {
    const [a, b] = frameSpan(h);
    for (let k = 0; k < FRAMES_PER_ROW; k++) {
      const t = a + ((b - a) * k) / (FRAMES_PER_ROW - 1);
      await run('ffmpeg', ['-v', 'error', '-y', '-ss', t.toFixed(2), '-i', m.sourceFile, '-frames:v', '1', '-vf', 'scale=320:-1', path.join(dir, `r${r}_${k}.jpg`)]);
    }
    const row = path.join(dir, `row${r}.jpg`);
    await run('ffmpeg', ['-v', 'error', '-y', '-i', path.join(dir, `r${r}_%d.jpg`), '-vf', `tile=${FRAMES_PER_ROW}x1`, row]);
    const seg = h.segmentIndex ?? 0;
    sheets.set(seg, [...(sheets.get(seg) ?? []), row]);
  }
  for (const [seg, rows] of sheets) {
    const sheet = path.join(base, `candidates-m${seg + 1}.jpg`);
    await run('ffmpeg', ['-v', 'error', '-y', ...rows.flatMap((f) => ['-i', f]), '-filter_complex', rows.length > 1 ? `vstack=${rows.length}` : 'null', sheet]);
    console.log(`match ${seg + 1} sheet: ${sheet}`);
  }
  for (const name of await readdir(dir)) if (name.startsWith('r') && !name.startsWith('row')) await rm(path.join(dir, name));
  if (!list.length) console.log('no candidate holds a kill the clip can contain');
  console.log('row  idx  match  start-end   frames      score  kill  reasons');
  for (const [r, { idx, h }] of list.entries()) {
    const [a, b] = frameSpan(h);
    const reasons = h.reasons.filter((x) => !x.startsWith('audio')).map((x) => x.slice(0, 48)).join('; ');
    console.log(`${r}    ${idx}    ${(h.segmentIndex ?? 0) + 1}      ${Math.round(h.start)}-${Math.round(h.end)}  ${Math.round(a)}-${Math.round(b)}  ${h.score}  ${h.killEvidence ?? '-'}  ${reasons}`);
  }
  console.log('next: look at each match sheet, pick only moments where a kill is on screen, then npm run gnp -- pick <vodId> <idx>[:start-end] ...');
}

/**
 * After render: one sheet with a row of frames per rendered Short (samples/shorts_check.jpg), in file order,
 * so each Short can be checked for a kill on screen before it is uploaded.
 */
export async function checkShorts(config: PipelineConfig, m: SessionManifest): Promise<void> {
  const shorts = m.outputs.filter((o) => o.kind === 'short');
  if (!shorts.length) throw new Error('check: no Shorts rendered, run render first');
  const base = path.join(sessionDir(config.dataDir, m.vodId), 'samples');
  const dir = path.join(base, 'shortcheck');
  await rm(dir, { recursive: true, force: true });
  await mkdir(dir, { recursive: true });
  const rows: string[] = [];
  const picked = m.highlights.filter((h) => h.use?.includes('short')).sort((a, b) => a.start - b.start);
  for (const [i, o] of shorts.entries()) {
    const dur = o.durationSec ?? 20;
    for (let k = 0; k < 8; k++) {
      await run('ffmpeg', ['-v', 'error', '-y', '-ss', (((dur - 0.1) * k) / 7).toFixed(2), '-i', o.file, '-frames:v', '1', '-vf', 'scale=180:-1', path.join(dir, `s${i}_${k}.jpg`)]);
    }
    const row = path.join(dir, `row${i}.jpg`);
    await run('ffmpeg', ['-v', 'error', '-y', '-i', path.join(dir, `s${i}_%d.jpg`), '-vf', 'tile=8x1', row]);
    rows.push(row);
  }
  const sheet = path.join(base, 'shorts_check.jpg');
  await run('ffmpeg', ['-v', 'error', '-y', ...rows.flatMap((f) => ['-i', f]), '-filter_complex', rows.length > 1 ? `vstack=${rows.length}` : 'null', sheet]);
  for (const name of await readdir(dir)) if (name.startsWith('s')) await rm(path.join(dir, name));
  console.log(`sheet: ${sheet}`);
  console.log('row  file  seconds  source window  reasons');
  for (const [i, o] of shorts.entries()) {
    const h = picked[i];
    console.log(`${i}    ${path.basename(o.file)}    ${(o.durationSec ?? 0).toFixed(0)}    ${h ? `${Math.round(h.start)}-${Math.round(h.end)}` : '-'}    ${h ? h.reasons.filter((x) => !x.startsWith('audio')).join('; ').slice(0, 80) : ''}`);
  }
  console.log('next: every row must show a kill on screen. If not, re-pick that moment (pick <vodId> ...) or drop it, then render again.');
}

/**
 * Contact sheet of evenly spaced frames between two times, for finding match boundaries by eye
 * when a game has no detector. Prints the time of every frame, row by row.
 */
export async function sheet(config: PipelineConfig, m: SessionManifest, args: string[]): Promise<void> {
  if (!m.sourceFile) throw new Error('sheet: no source file, run fetch first');
  const start = Number(args[0] ?? 0);
  const end = Number(args[1] ?? m.durationSec ?? 0);
  const count = Math.min(Math.max(Number(args[2] ?? 24), 2), 48);
  if (!(end > start)) throw new Error('sheet: usage: sheet <vodId> <startSec> <endSec> [count]');
  const base = path.join(sessionDir(config.dataDir, m.vodId), 'samples');
  const dir = path.join(base, 'sheet');
  await rm(dir, { recursive: true, force: true });
  await mkdir(dir, { recursive: true });
  const times = Array.from({ length: count }, (_, i) => start + ((end - start) * i) / (count - 1));
  for (const [i, t] of times.entries()) {
    await run('ffmpeg', ['-v', 'error', '-y', '-ss', t.toFixed(2), '-i', m.sourceFile, '-frames:v', '1', '-vf', 'scale=320:-1', path.join(dir, `f${String(i).padStart(2, '0')}.jpg`)]);
  }
  const cols = 6;
  const out = path.join(base, `sheet-${Math.round(start)}-${Math.round(end)}.jpg`);
  await run('ffmpeg', ['-v', 'error', '-y', '-i', path.join(dir, 'f%02d.jpg'), '-frames:v', '1', '-vf', `tile=${cols}x${Math.ceil(count / cols)}`, out]);
  await rm(dir, { recursive: true, force: true });
  console.log(`sheet: ${out}`);
  for (let r = 0; r * cols < count; r++) {
    console.log(`row ${r}: ${times.slice(r * cols, (r + 1) * cols).map((t) => Math.round(t)).join(' ')}`);
  }
}


/** `picks` are highlight indexes, each optionally with a new window: "3" or "3:1455-1511". */
export async function pick(config: PipelineConfig, m: SessionManifest, picks: string[]): Promise<void> {
  if (!picks.length) throw new Error('pick: give highlight indexes, e.g. pick <vodId> 0 3:1455-1511');
  for (const h of m.highlights) delete h.use;
  for (const p of picks) {
    const mm = p.match(/^(\d+)(?::(\d+(?:\.\d+)?)-(\d+(?:\.\d+)?))?$/);
    if (!mm) throw new Error(`pick: bad pick "${p}"`);
    const h = m.highlights[Number(mm[1])];
    if (!h) throw new Error(`pick: no highlight ${mm[1]}`);
    if (mm[2] && mm[3]) {
      h.start = Number(mm[2]);
      h.end = Number(mm[3]);
    }
    if (h.end - h.start > config.shorts.maxSeconds) throw new Error(`pick: ${p} is longer than ${config.shorts.maxSeconds}s`);
    h.use = ['short'];
  }
  await writeManifest(config.dataDir, m);
  console.log(m.highlights.filter((h) => h.use).map((h) => `${Math.round(h.start)}-${Math.round(h.end)} match ${(h.segmentIndex ?? 0) + 1}`).join('\n'));
  console.log('next: npm run gnp -- render <vodId>');
}

/** Reads map and difficulty off the Mission Results screen near the end of a match. */
async function resultsInfo(src: string, at: number): Promise<{ map?: string; difficulty?: string }> {
  const png = `/tmp/gnp-results-${process.pid}.png`;
  await run('ffmpeg', ['-v', 'error', '-y', '-ss', String(at), '-i', src, '-frames:v', '1', '-vf', 'scale=1280:720,crop=1280:420:0:0,format=gray,negate', png]);
  const { stdout } = await run('tesseract', [png, '-', '--psm', '6']);
  const lines = stdout.split('\n').map((l) => l.trim()).filter(Boolean);
  const i = lines.findIndex((l) => /SIEGE\s*-/.test(l));
  const mapLine = i >= 0 ? lines.slice(i + 1).find((l) => !/MISSION|RES/.test(l)) : undefined;
  const map = mapLine?.replace(/[^A-Z' ]/g, '').trim().toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());
  const difficulty = stdout.match(/DIFFICULTY BONUS\.?\s+([A-Z]+)/)?.[1]?.toLowerCase().replace(/^\w/, (c) => c.toUpperCase());
  return { map: map || undefined, difficulty };
}

function missionOf(label?: string): string | undefined {
  return label?.match(/^Horde Siege: (.+)$/)?.[1];
}

/** Drafts copy for outputs that have none. Plain voice, no dashes, nothing invented: only what OCR read. */
/**
 * Warzone drafts from the segment labels (mode and placement) and the Shorts' event reasons.
 * Claude tightens them after looking at the frames, then the creator edits.
 */
function copyWarzone(config: PipelineConfig, m: SessionManifest): void {
  const tail = `\n\nStreamed live on Twitch: ${TWITCH}${config.twitchChannel}\n\n`;
  const tags = '#Warzone #CallofDuty';
  const outcome = (label?: string) => {
    const r = label?.split(': ')[1];
    if (r === 'win') return 'Win';
    if (r && /place$/.test(r)) return r.replace(/^(\d+\w\w) place$/, '$1 Place');
    return undefined;
  };
  const mode = (label?: string) => label?.split(':')[0]?.replace(/ \(.*\)$/, '') ?? 'Battle Royale';
  for (const o of m.outputs) {
    const seg = o.kind === 'match' ? m.segments[Number(o.id.split('-').pop())] : undefined;
    // Render fills a match title with the segment label. That is a placeholder, not copy.
    if (o.title && !(seg && o.title === seg.label)) continue;
    if (o.kind === 'match' && seg) {
      const res = outcome(seg.label);
      o.title = `${res ? `${res} in ` : ''}${mode(seg.label)} | Call of Duty: Warzone`;
      o.description = `A full ${mode(seg.label)} match${res ? ` that ended in ${res.toLowerCase()}` : ''}, from the plane to the end screen.${tail}${tags}`;
    }
    if (o.kind === 'short') {
      const flagged = m.highlights.filter((h) => h.use?.includes('short')).sort((a, b) => a.start - b.start);
      const h = flagged[Number(o.id.split('-').pop())];
      if (!h) continue;
      const r = h.reasons.join(' ');
      const runUp = r.match(/run-up to (\w+(?: place)?)/)?.[1];
      const hook = runUp ? `The push to ${runUp}` : /squad-wipe/.test(r) ? 'Squad wipe' : /\d+ kills/.test(r) ? 'Multi kill' : 'Warzone fight';
      o.title = `${hook} | Call of Duty: Warzone`;
      o.description = `${mode(m.segments[h.segmentIndex ?? -1]?.label)}.${tail}#Shorts ${tags}`;
    }
  }
}

export async function copy(config: PipelineConfig, m: SessionManifest): Promise<void> {
  if (!m.sourceFile) throw new Error('copy: no source file');
  if (m.segments.length && !m.segments.some((s) => s.game === 'warzone' || s.game === 'gears-e-day')) {
    console.log('No built-in copy template for this game. The copywriter agent writes titles and descriptions from config/creator-profile.md.');
    return;
  }
  if (m.segments.length && m.segments.every((x) => x.game === 'warzone')) {
    copyWarzone(config, m);
    await writeManifest(config.dataDir, m);
    for (const o of m.outputs) console.log(`${o.id}\n  ${o.title ?? '(no draft)'}\n  ${(o.description ?? '').split('\n')[0]}`);
    console.log('Drafts only. Claude tightens them, the creator edits.');
    return;
  }
  const tail = `\n\nStreamed live on Twitch: ${TWITCH}${config.twitchChannel}\n\n`;
  const tags = '#GearsOfWar #GearsEDay #HordeSiege';
  for (const o of m.outputs) {
    if (o.title) continue;
    if (o.kind === 'match') {
      const seg = m.segments[Number(o.id.split('-').pop())];
      const mission = missionOf(seg?.label);
      if (!seg || !mission) continue;
      const info = await resultsInfo(m.sourceFile, seg.end - 8);
      const where = [info.map && `on ${info.map}`, info.difficulty && `${info.difficulty} difficulty`].filter(Boolean).join(', ');
      o.title = `${mission} | Gears of War: E-Day Horde Siege`;
      o.description = `Horde Siege mission ${mission}${where ? ` ${where}` : ''}. The full mission, from the countdown to the results screen.${tail}${tags}`;
    }
    if (o.kind === 'short') {
      const flagged = m.highlights.filter((h) => h.use?.includes('short')).sort((a, b) => a.start - b.start);
      const h = flagged[Number(o.id.split('-').pop())];
      // Biggest kill count wins, so "DECIMATED: Killed 10 enemies" beats a garbled read of a 5 kill ribbon.
      const kills = (r: string) => Number(r.match(/(\d+)\s*(?:enem|kill)/i)?.[1] ?? (/multi|execut|headshot/i.test(r) ? 2 : /kill|enem/i.test(r) ? 1 : 0));
      // Ribbons seen all night (WARMING UP) make weaker titles than rare ones (BOOM! BABY), so common names rank lower.
      const freq = new Map<string, number>();
      for (const r of m.highlights.flatMap((x) => x.reasons)) {
        const n = r.split(':')[0]!.trim();
        freq.set(n, (freq.get(n) ?? 0) + 1);
      }
      const rank = (r: string) => kills(r) - ((freq.get(r.split(':')[0]!.trim()) ?? 0) >= 3 ? 4 : 0);
      const ribbon = [...(h?.reasons ?? [])].filter((r) => !r.startsWith('audio')).sort((a, b) => rank(b) - rank(a))[0];
      const name = ribbon?.split(':')[0]?.trim();
      const mission = missionOf(m.segments[h?.segmentIndex ?? -1]?.label);
      if (!name) continue;
      o.title = `${name} | Gears of War: E-Day`;
      o.description = `${mission ? `Horde Siege, ${mission}.` : 'Horde Siege.'}${tail}#Shorts ${tags}`;
    }
  }
  await writeManifest(config.dataDir, m);
  for (const o of m.outputs) console.log(`${o.id}\n  ${o.title ?? '(no draft)'}\n  ${(o.description ?? '').split('\n')[0]}`);
  console.log('Drafts only. Claude tightens them, the creator edits.');
}

function safeName(s: string): string {
  return s.replace(/[^A-Za-z0-9 .'_-]/g, '').replace(/\s+/g, ' ').trim();
}

/** YouTube Studio takes 15 files at a time. */
const STUDIO_BATCH = 15;

/**
 * Links (or copies, where links fail) with readable names, in one "batch N" folder per 15 files, since that is what Studio takes
 * in one go. Select all in one folder is one upload. Next to them <session>/upload.json has {id, batch, file, title, description}
 * for scripts/studio/helpers.js.
 */
export async function uploadFolder(config: PipelineConfig, m: SessionManifest): Promise<void> {
  const dir = path.join(sessionDir(config.dataDir, m.vodId), 'upload');
  await rm(dir, { recursive: true, force: true });
  await mkdir(dir, { recursive: true });
  const items: { id: string; batch: number; file: string; title?: string; description?: string }[] = [];
  const flagged = m.highlights.filter((h) => h.use?.includes('short')).sort((a, b) => a.start - b.start);
  const perMatchCount = new Map<number, number>();
  const named = (o: OutputItem, i: number) => {
    const base = safeName((o.title ?? o.id).split('|')[0] ?? o.id);
    if (o.kind !== 'short') return `${i + 1} ${base}.mp4`;
    // Shorts are named by match, e.g. "Match 2 Short 1 ...", since each match gets its own.
    const match = (flagged[Number(o.id.split('-').pop())]?.segmentIndex ?? 0) + 1;
    const n = (perMatchCount.get(match) ?? 0) + 1;
    perMatchCount.set(match, n);
    return `Match ${match} Short ${n} ${base}.mp4`;
  };
  for (const kind of ['match', 'short'] as const) {
    const outs = m.outputs.filter((o) => o.kind === kind && o.review !== 'rejected');
    for (const [i, o] of outs.entries()) {
      const name = named(o, i);
      const batch = Math.floor(items.length / STUDIO_BATCH) + 1;
      const folder = path.join(dir, `batch ${batch}`);
      await mkdir(folder, { recursive: true });
      try {
        await symlink(path.relative(folder, o.file), path.join(folder, name));
      } catch {
        // Some host folders (for example a Windows folder mounted into the shell) refuse symlinks. Copy instead.
        await copyFile(o.file, path.join(folder, name));
      }
      items.push({ id: o.id, batch, file: name, title: o.title, description: o.description });
    }
  }
  // Kept beside the folder, not in it, so selecting everything in the picker only grabs videos.
  await writeFile(path.join(sessionDir(config.dataDir, m.vodId), 'upload.json'), JSON.stringify(items, null, 2) + '\n');
  const last = items.at(-1)?.batch ?? 0;
  for (let b = 1; b <= last; b++) {
    const list = items.filter((it) => it.batch === b);
    const bytes = await Promise.all(list.map((it) => stat(m.outputs.find((o) => o.id === it.id)!.file).then((s) => s.size)));
    console.log(`batch ${b} of ${last}: ${list.length} files, ${(bytes.reduce((x, y) => x + y, 0) / 1e9).toFixed(1)} GB, folder ${path.join(dir, `batch ${b}`)}`);
    for (const it of list) console.log(`  ${it.file}${it.title ? '' : '  (no title yet)'}`);
  }
  console.log('One batch per upload dialog, all in the same Studio tab. Save every file in a batch before opening the dialog for the next.');
}

/**
 * Records what happened in YouTube Studio: `mark <vodId> <outputId> youtube=<videoId> review=<status>`.
 * outputId can be "matches", "shorts" or "all" for review changes across many outputs.
 */
export async function mark(config: PipelineConfig, m: SessionManifest, args: string[]): Promise<void> {
  const [target, ...pairs] = args;
  if (!target || !pairs.length) throw new Error('mark: mark <vodId> <outputId|matches|shorts|all> youtube=<id> review=<status>');
  const outs = m.outputs.filter((o) =>
    target === 'all' ? true : target === 'matches' ? o.kind === 'match' : target === 'shorts' ? o.kind === 'short' : o.id === target,
  );
  if (!outs.length) throw new Error(`mark: no output matches "${target}"`);
  const statuses = ['pending', 'approved', 'rejected', 'uploaded-private', 'public'];
  for (const pair of pairs) {
    const [k, v] = pair.split('=');
    if (!k || !v) throw new Error(`mark: bad "${pair}"`);
    if (k === 'youtube') {
      if (outs.length !== 1) throw new Error('mark: youtube= needs a single output id');
      outs[0]!.youtubeVideoId = v;
    } else if (k === 'review') {
      if (!statuses.includes(v)) throw new Error(`mark: review must be one of ${statuses.join(', ')}`);
      for (const o of outs) o.review = v as OutputItem['review'];
    } else throw new Error(`mark: unknown key ${k}`);
  }
  if (m.outputs.every((o) => o.review === 'uploaded-private' || o.review === 'public')) {
    m.stages.upload = { status: 'done', updatedAt: new Date().toISOString() };
  }
  await writeManifest(config.dataDir, m);
  for (const o of outs) console.log(`${o.id}  ${o.review}  ${o.youtubeVideoId ?? ''}`);
}
