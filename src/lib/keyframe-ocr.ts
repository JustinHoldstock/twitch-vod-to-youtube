import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { run } from './exec.ts';

/**
 * OCR of one screen region at every keyframe (Twitch puts one every 2s) inside time ranges.
 * Resumable: chunks are indexed when extracted, each crop is deleted once its text is saved,
 * and the work stops at `deadline` so the caller can run it again.
 */

const CHUNK_SEC = 600;
const PARALLEL = 3;

export interface OcrJob {
  src: string;
  dir: string;
  /** Container start time, since -copyts timestamps include it. */
  startTime: number;
  ranges: { start: number; end: number }[];
  /** ffmpeg filter from one 1280x720 frame to the image tesseract reads. Every frame is scaled to 1280x720 first, since the stream can be 1080p. */
  filter: string;
  psm: number;
  /** Extra tesseract arguments, e.g. a character whitelist. */
  tessArgs?: string[];
  deadline: number;
}

export interface OcrRead {
  t: number;
  text: string;
}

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

async function extractChunk(job: OcrJob, from: number, len: number): Promise<void> {
  const name = `${Math.round(from)}`;
  const index = path.join(job.dir, `${name}.json`);
  if (await exists(index)) return;
  const frameDir = path.join(job.dir, name);
  await rm(frameDir, { recursive: true, force: true });
  await mkdir(frameDir, { recursive: true });
  const { stderr } = await run('ffmpeg', [
    '-hide_banner', '-v', 'info', '-skip_frame', 'nokey', '-ss', String(from), '-t', String(len + 1), '-copyts', '-i', job.src,
    '-an', '-filter_complex', `showinfo,scale=1280:720,${job.filter}`, '-vsync', '0', path.join(frameDir, '%d.png'),
  ]);
  const frames: ChunkIndex['frames'] = [];
  for (const line of stderr.split('\n')) {
    const m = line.match(/Parsed_showinfo.*\bn:\s*(\d+).*\bpts_time:([\d.]+)/);
    if (!m) continue;
    const t = Number(m[2]) - job.startTime;
    if (t < from - 1 || t >= from + len) continue;
    frames.push({ file: path.join(name, `${Number(m[1]) + 1}.png`), t: Math.round(t * 1000) / 1000 });
  }
  await writeFile(index, JSON.stringify({ frames } satisfies ChunkIndex));
}

async function ocrOne(job: OcrJob, file: string): Promise<void> {
  const png = path.join(job.dir, file);
  const base = png.replace(/\.png$/, '');
  if (await exists(`${base}.txt`)) return;
  await run('tesseract', [png, `${base}.tmp`, '--psm', String(job.psm), ...(job.tessArgs ?? [])], { env: { OMP_THREAD_LIMIT: '1' } });
  await rename(`${base}.tmp.txt`, `${base}.txt`);
  await rm(png, { force: true });
}

export async function ocrKeyframes(job: OcrJob): Promise<OcrRead[] | 'partial'> {
  await mkdir(job.dir, { recursive: true });
  for (const r of job.ranges) {
    for (let c = r.start; c < r.end; c += CHUNK_SEC) {
      if (Date.now() > job.deadline) return 'partial';
      await extractChunk(job, c, Math.min(CHUNK_SEC, r.end - c));
    }
  }

  const all: ChunkIndex['frames'] = [];
  for (const name of (await readdir(job.dir)).filter((n) => n.endsWith('.json'))) {
    all.push(...(JSON.parse(await readFile(path.join(job.dir, name), 'utf8')) as ChunkIndex).frames);
  }
  all.sort((a, b) => a.t - b.t);

  const todo: string[] = [];
  for (const f of all) if (!(await exists(path.join(job.dir, f.file.replace(/\.png$/, '.txt'))))) todo.push(f.file);
  let next = 0;
  let stopped = false;
  const worker = async () => {
    while (next < todo.length) {
      if (Date.now() > job.deadline) {
        stopped = true;
        return;
      }
      await ocrOne(job, todo[next++]!);
    }
  };
  await Promise.all(Array.from({ length: PARALLEL }, worker));
  if (stopped) {
    console.log(`OCR ${all.length - (todo.length - next)}/${all.length} frames in ${path.basename(job.dir)}`);
    return 'partial';
  }

  const reads: OcrRead[] = [];
  for (const f of all) {
    const text = await readFile(path.join(job.dir, f.file.replace(/\.png$/, '.txt')), 'utf8');
    reads.push({ t: f.t, text: text.replace(/\s+/g, ' ').trim() });
  }
  return reads;
}
