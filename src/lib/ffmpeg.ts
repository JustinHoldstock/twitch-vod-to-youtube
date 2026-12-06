import { run } from './exec.ts';

const X264 = ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-c:a', 'aac', '-b:a', '160k', '-movflags', '+faststart'];

export async function probeDuration(file: string): Promise<number> {
  const { stdout } = await run('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', file]);
  return Number.parseFloat(stdout.trim());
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
    `[b]crop=iw*13/16:ih:iw*3/32:0,scale=${width}:-2[fg]`,
    '[bg][fg]overlay=(W-w)/2:(H-h)/2',
  ].join(';');
  await run('ffmpeg', ['-y', '-ss', String(start), '-i', src, '-t', String(end - start), '-filter_complex', vf, ...X264, out]);
}

/** Joins clips that share codec settings (all made by cutEncode). */
export async function concat(listFile: string, out: string): Promise<void> {
  await run('ffmpeg', ['-y', '-f', 'concat', '-safe', '0', '-i', listFile, '-c', 'copy', '-movflags', '+faststart', out]);
}

/** Grabs one frame per `everySec` seconds as JPEGs for OCR and vision scoring. */
export async function sampleFrames(src: string, outPattern: string, everySec: number): Promise<void> {
  await run('ffmpeg', ['-y', '-i', src, '-vf', `fps=1/${everySec},scale=1280:-2`, '-q:v', '4', outPattern]);
}
