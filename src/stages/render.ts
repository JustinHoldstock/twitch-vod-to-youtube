import { mkdir, readdir, rename, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Budget, concat, cutEncode, cutQuality, cutVertical } from '../lib/ffmpeg.ts';
import { sessionDir, setStage, writeManifest } from '../manifest.ts';
import type { Highlight, OutputItem, PipelineConfig, SessionManifest } from '../types.ts';

const pad = (n: number) => String(n).padStart(2, '0');

async function finished(file: string): Promise<boolean> {
  try {
    return (await stat(file)).size > 0;
  } catch {
    return false;
  }
}

/**
 * Renders `file` once. Writes to a temp name and renames when finished, so a run
 * killed by the shell time cap never leaves a half-written file that looks done.
 * Calling render again picks up where the last call stopped.
 */
async function once(file: string, make: (tmp: string) => Promise<void>): Promise<void> {
  if (await finished(file)) return;
  const tmp = file.replace(/\.mp4$/, '.tmp.mp4');
  await make(tmp);
  await rename(tmp, file);
}

/** Highest scoring highlights that fit in `budgetSec`, returned in time order. */
function pickHighlights(all: Highlight[], budgetSec: number): Highlight[] {
  const picked: Highlight[] = [];
  let used = 0;
  for (const h of [...all].sort((a, b) => b.score - a.score)) {
    const len = h.end - h.start;
    if (used + len > budgetSec) continue;
    picked.push(h);
    used += len;
  }
  return picked.sort((a, b) => a.start - b.start);
}

/**
 * Renders in batches that fit one shell call: Shorts first, since those get reviewed, then the matches.
 * Returns 'partial' when the next job would not fit, so the caller just runs it again.
 */
export async function render(config: PipelineConfig, m: SessionManifest): Promise<void | 'partial'> {
  if (!m.sourceFile) throw new Error('render: no source file, run fetch first');
  const src = m.sourceFile;
  const out = path.join(sessionDir(config.dataDir, m.vodId), 'outputs');
  await mkdir(path.join(out, 'matches'), { recursive: true });
  await mkdir(path.join(out, 'shorts'), { recursive: true });
  await mkdir(path.join(out, 'clips'), { recursive: true });
  setStage(m, 'render', 'running');
  await writeManifest(config.dataDir, m);

  const budget = new Budget(Math.min(Date.now() + Number(process.env.GNP_BUDGET_SEC ?? 160) * 1000, Number(process.env.GNP_DEADLINE ?? Infinity)));
  const matches: OutputItem[] = [];
  const reels: OutputItem[] = [];
  const shorts: OutputItem[] = [];
  const partial = async (): Promise<'partial'> => {
    const left = (dir: string, of: number) => readdir(path.join(out, dir)).then((l) => `${l.filter((n) => /^\d\d(-[a-z-]+)?\.mp4$/.test(n)).length}/${of}`);
    console.log(`render: Shorts ${await left('shorts', shortCandidates.length)}, matches ${await left('matches', m.segments.length)}`);
    return 'partial';
  };
  const flagged = m.highlights.some((h) => h.use?.length);
  const shortCandidates = flagged
    ? m.highlights.filter((h) => h.use?.includes('short')).sort((a, b) => a.start - b.start)
    : m.segments
        .flatMap((seg) => m.highlights.filter((h) => h.segmentIndex === seg.index && (h.killEvidence === undefined || h.killEvidence > 0)).sort((a, b) => b.score - a.score).slice(0, config.shorts.perMatch))
        .sort((a, b) => a.start - b.start);
  try {
    for (const [i, h] of shortCandidates.entries()) {
      const end = Math.min(h.end, h.start + config.shorts.maxSeconds);
      const file = path.join(out, 'shorts', `${pad(i)}.mp4`);
      if (!(await finished(file))) {
        if (!budget.fits('short', end - h.start)) return await partial();
        await budget.run('short', end - h.start, () => once(file, (tmp) => cutVertical(src, tmp, h.start, end, config.shorts.width, config.shorts.height)));
      }
      shorts.push({ id: `${m.vodId}-short-${i}`, kind: 'short', file, durationSec: end - h.start, review: 'pending' });
    }

    // No full-night upload: matches, an optional reel and Shorts only.
    for (const s of m.segments) {
      const file = path.join(out, 'matches', `${pad(s.index + 1)}-${s.game}.mp4`);
      if (!(await finished(file))) {
        const tmp = file.replace(/\.mp4$/, '.tmp.mp4');
        if ((await cutQuality(src, tmp, s.start, s.end, `${file}.chunks`, budget)) === 'partial') return await partial();
        await rename(tmp, file);
      }
      matches.push({ id: `${m.vodId}-match-${s.index}`, kind: 'match', file, durationSec: s.end - s.start, review: 'pending', ...(s.label ? { title: s.label } : {}) });
    }

    const forReel = flagged ? m.highlights.filter((h) => h.use?.includes('reel')) : m.highlights;
    const reel = config.highlights.targetSeconds > 0 ? pickHighlights(forReel, config.highlights.targetSeconds) : [];
    if (reel.length) {
      const clipFiles: string[] = [];
      for (const [i, h] of reel.entries()) {
        const file = path.join(out, 'clips', `${pad(i)}.mp4`);
        await once(file, (tmp) => cutEncode(src, tmp, h.start, h.end));
        clipFiles.push(file);
      }
      const list = path.join(out, 'clips', 'list.txt');
      await writeFile(list, clipFiles.map((f) => `file '${f}'`).join('\n') + '\n');
      const file = path.join(out, 'highlights.mp4');
      await once(file, (tmp) => concat(list, tmp));
      const durationSec = reel.reduce((t, h) => t + h.end - h.start, 0);
      reels.push({ id: `${m.vodId}-reel`, kind: 'highlight-reel', file, durationSec, review: 'pending' });
    }

    // Keep copy, review state and YouTube ids from an earlier render of the same outputs.
    const outputs = [...matches, ...reels, ...shorts];
    const prev = new Map(m.outputs.map((o) => [o.id, o]));
    m.outputs = outputs.map((o) => {
      const p = prev.get(o.id);
      return p ? { ...o, ...p, file: o.file, durationSec: o.durationSec } : o;
    });
    setStage(m, 'render', 'done');
  } catch (err) {
    setStage(m, 'render', 'failed', String(err));
    throw err;
  } finally {
    await writeManifest(config.dataDir, m);
  }
}
