import { readdir, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { listSessions, readManifest, sessionDir, writeManifest } from '../manifest.ts';
import type { PipelineConfig, SessionManifest } from '../types.ts';

/**
 * yt-dlp leaves source.mp4.part, source.mp4.ytdl, source.mp4.part-Frag<N>, source.f<N>.mp4 and
 * similar files beside the download. Everything named source.* except the finished source.mp4
 * is a leftover.
 */
export function isYtdlpLeftover(name: string): boolean {
  return name.startsWith('source.') && name !== 'source.mp4';
}

/** Removes yt-dlp leftovers from one session folder. Returns how many files and bytes went. */
export async function removeLeftovers(dir: string): Promise<{ count: number; bytes: number }> {
  let count = 0;
  let bytes = 0;
  let names: string[] = [];
  try {
    names = await readdir(dir);
  } catch {
    return { count, bytes };
  }
  for (const name of names.filter(isYtdlpLeftover)) {
    const file = path.join(dir, name);
    try {
      bytes += (await stat(file)).size;
    } catch {}
    await rm(file, { recursive: true, force: true });
    count++;
  }
  return { count, bytes };
}

const mb = (n: number) => `${(n / 1e6).toFixed(1)} MB`;

/**
 * Deletes a session's video and working files once its videos are live, so the Mac
 * keeps scripts and tools, not video. Only manifest.json stays, which also stops
 * discover from picking the VOD up again.
 *
 * Also removes yt-dlp fragments: first from this session, then from every other session whose
 * download is finished (fetch done) or already cleaned. A session still downloading is left
 * alone, since its .part files are what resume uses.
 *
 * Refuses unless every output is public. Run it only after the creator says they are happy
 * with what was posted. `force` skips the public check (for a VOD he wants dropped).
 */
export async function clean(config: PipelineConfig, m: SessionManifest, force = false): Promise<void> {
  const notPublic = m.outputs.filter((o) => o.review !== 'public');
  if (!force && (m.outputs.length === 0 || notPublic.length)) {
    const ids = notPublic.map((o) => `${o.id} (${o.review})`).join(', ') || 'no outputs yet';
    throw new Error(`clean: not everything is public: ${ids}. Pass --force to clean anyway.`);
  }
  const dir = sessionDir(config.dataDir, m.vodId);
  const own = await removeLeftovers(dir);
  if (own.count) console.log(`removed ${own.count} yt-dlp leftover file(s), ${mb(own.bytes)}`);
  const removed: string[] = [];
  for (const name of await readdir(dir)) {
    if (name === 'manifest.json') continue;
    await rm(path.join(dir, name), { recursive: true, force: true });
    removed.push(name);
  }
  m.cleanedAt = new Date().toISOString();
  delete m.sourceFile;
  await writeManifest(config.dataDir, m);
  console.log(`removed ${removed.length ? removed.join(', ') : 'nothing'}`);

  let swept = 0;
  let sweptBytes = 0;
  for (const id of await listSessions(config.dataDir)) {
    if (id === m.vodId) continue;
    const other = await readManifest(config.dataDir, id);
    if (!other || !(other.cleanedAt || other.stages.fetch.status === 'done')) continue;
    const r = await removeLeftovers(sessionDir(config.dataDir, id));
    swept += r.count;
    sweptBytes += r.bytes;
  }
  if (swept) console.log(`removed ${swept} yt-dlp leftover file(s) from other finished sessions, ${mb(sweptBytes)}`);
}
