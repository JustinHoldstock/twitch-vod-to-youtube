import { mkdir, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { run } from './exec.ts';

const X264 = ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-c:a', 'aac', '-b:a', '160k', '-movflags', '+faststart'];

/** Light deblock for Twitch macroblocking (about 3.5 Mbps source) before re-encoding at a higher bitrate. */
const DEBLOCK = 'hqdn3d=1.0:1.0:2.5:2.5';
/** Quality encode for matches: 1080p, up to 10 Mbps, keyframe every 2 seconds so chunks join cleanly. */
const QUALITY_VIDEO = ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '17', '-maxrate', '10M', '-bufsize', '20M', '-profile:v', 'high', '-pix_fmt', 'yuv420p', '-g', '60', '-keyint_min', '60', '-sc_threshold', '0'];
/** Shorts are short, so they get the medium preset (slow does not finish inside one shell call). */
const SHORT_X264 = ['-c:v', 'libx264', '-preset', 'medium', '-crf', '16', '-maxrate', '12M', '-bufsize', '24M', '-profile:v', 'high', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart'];
const CHUNK_SEC = 60;

export async function probeDuration(file: string): Promise<number> {
  const { stdout } = await run('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', file]);
  return Number.parseFloat(stdout.trim());
}

/** Video frames per second, e.g. 29.97 for 30000/1001. */
export async function probeFps(file: string): Promise<number> {
  const { stdout } = await run('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=r_frame_rate', '-of', 'default=nw=1:nk=1', file]);
  const [num, den] = stdout.trim().split('\n')[0]!.split('/').map(Number);
  const fps = num! / (den || 1);
  if (!Number.isFinite(fps) || fps <= 0) throw new Error(`probeFps: could not read frame rate of ${file}`);
  return fps;
}

/** Container start time. Twitch MPEG-TS files start well above zero, and -copyts timestamps include it. */
export async function probeStartTime(file: string): Promise<number> {
  const { stdout } = await run('ffprobe', ['-v', 'error', '-show_entries', 'format=start_time', '-of', 'default=nw=1:nk=1', file]);
  return Number.parseFloat(stdout.trim()) || 0;
}

/** Fast cut with stream copy. Lands on keyframes, so edges can be off by a couple of seconds. Fine for full matches. */
export async function cutCopy(src: string, out: string, start: number, end: number): Promise<void> {
  await run('ffmpeg', ['-y', '-ss', String(start), '-i', src, '-t', String(end - start), '-c', 'copy', '-avoid_negative_ts', 'make_zero', out]);
}

/** Frame-accurate re-encoded cut. Use for highlight clips. */
export async function cutEncode(src: string, out: string, start: number, end: number): Promise<void> {
  await run('ffmpeg', ['-y', '-ss', String(start), '-i', src, '-t', String(end - start), ...X264, out]);
}

/**
 * Vertical Short: a wide center crop that keeps the ribbons (bottom right) and most of the action,
 * placed over a blurred, zoomed copy of the same frame that fills the 9:16 canvas.
 */
export async function cutVertical(src: string, out: string, start: number, end: number, width: number, height: number): Promise<void> {
  const vf = [
    '[0:v]split[a][b]',
    `[a]scale=${width}:${height}:force_original_aspect_ratio=increase,crop=${width}:${height},boxblur=20:2[bg]`,
    `[b]${DEBLOCK},crop=iw*13/16:ih:iw*3/32:0,scale=${width}:-2[fg]`,
    '[bg][fg]overlay=(W-w)/2:(H-h)/2',
  ].join(';');
  await run('ffmpeg', ['-y', '-ss', String(start), '-i', src, '-t', String(end - start), '-filter_complex', vf, ...SHORT_X264, out]);
}

/** Joins clips that share codec settings (all made by cutEncode). */
export async function concat(listFile: string, out: string): Promise<void> {
  await run('ffmpeg', ['-y', '-f', 'concat', '-safe', '0', '-i', listFile, '-c', 'copy', '-movflags', '+faststart', out]);
}

/** Grabs one frame per `everySec` seconds as JPEGs for OCR and vision scoring. */
export async function sampleFrames(src: string, outPattern: string, everySec: number): Promise<void> {
  await run('ffmpeg', ['-y', '-i', src, '-vf', `fps=1/${everySec},scale=1280:-2`, '-q:v', '4', outPattern]);
}

/**
 * Time left in this shell call. A job killed at the cap is lost work, so a job only starts when it should fit.
 * The first job of a call always runs, or a slow machine would never get anywhere.
 */
export class Budget {
  private started = 0;
  private readonly deadline: number;
  /** Seconds of encoding per second of video, by kind of job. Learned as jobs finish. */
  private readonly rate: Record<string, number> = { match: 1, short: 2.8 };

  constructor(deadline: number) {
    this.deadline = deadline;
  }

  fits(kind: string, videoSec: number): boolean {
    return this.started === 0 || Date.now() + videoSec * (this.rate[kind] ?? 1) * 1000 <= this.deadline;
  }

  async run(kind: string, videoSec: number, job: () => Promise<void>): Promise<void> {
    this.started++;
    const t = Date.now();
    await job();
    // Short tail chunks say little about speed.
    if (videoSec >= 10) this.rate[kind] = (this.rate[kind] ?? 1) * 0.5 + ((Date.now() - t) / 1000 / videoSec) * 0.5;
  }
}

/**
 * Quality cut for full matches: re-encoded at 1080p with a higher bitrate than the Twitch source.
 * Video goes in 60 second chunks kept in `chunkDir`, so a shell call killed at the time cap loses at most
 * one chunk and the next call carries on. With a budget it stops before a chunk that would not fit and returns 'partial'. Audio is encoded once and muxed in, so no clicks at chunk joins.
 */
export async function cutQuality(src: string, out: string, start: number, end: number, chunkDir: string, budget?: Budget): Promise<void | 'partial'> {
  await mkdir(chunkDir, { recursive: true });
  const total = end - start;
  // A chunk must be a whole number of frames. At 29.97 fps, 60 seconds is 1798.2 frames, so ffmpeg wrote 1799
  // and every join pushed the video 0.027s behind the audio (half a second by the end of a match).
  const fps = await probeFps(src);
  const chunkFrames = Math.round(CHUNK_SEC * fps);
  const chunkSec = chunkFrames / fps;
  const n = Math.ceil(total / chunkSec);
  const names: string[] = [];
  for (let i = 0; i < n; i++) {
    const name = `${String(i).padStart(4, '0')}.mp4`;
    names.push(name);
    const file = path.join(chunkDir, name);
    try {
      if ((await stat(file)).size > 0) continue;
    } catch {}
    const tmp = file.replace(/\.mp4$/, '.tmp.mp4');
    const cs = start + i * chunkSec;
    const dur = Math.min(chunkSec, end - cs);
    const encode = async () => {
      await run('ffmpeg', ['-y', '-ss', String(cs), '-i', src, '-t', String(dur), '-frames:v', String(chunkFrames), '-an', '-vf', DEBLOCK, ...QUALITY_VIDEO, tmp]);
      await rename(tmp, file);
    };
    if (!budget) await encode();
    else if (budget.fits('match', dur)) await budget.run('match', dur, encode);
    else return 'partial';
  }
  // Audio and the join take well under a minute for a long match.
  if (budget && !budget.fits('match', 45)) return 'partial';
  const audio = path.join(chunkDir, 'audio.m4a');
  try {
    if ((await stat(audio)).size === 0) throw new Error('empty');
  } catch {
    await run('ffmpeg', ['-y', '-ss', String(start), '-i', src, '-t', String(total), '-vn', '-c:a', 'aac', '-b:a', '192k', audio + '.tmp.m4a']);
    await rename(audio + '.tmp.m4a', audio);
  }
  const list = path.join(chunkDir, 'list.txt');
  await writeFile(list, names.map((f) => `file '${path.join(chunkDir, f)}'`).join('\n') + '\n');
  await run('ffmpeg', ['-y', '-f', 'concat', '-safe', '0', '-i', list, '-i', audio, '-map', '0:v', '-map', '1:a', '-c', 'copy', '-movflags', '+faststart', out]);
  const left = await readdir(chunkDir);
  if (left.length) await rm(chunkDir, { recursive: true, force: true });
}
