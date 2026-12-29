import path from 'node:path';
import { listVods, downloadVod } from '../lib/ytdlp.ts';
import { probeDuration } from '../lib/ffmpeg.ts';
import { removeLeftovers } from './clean.ts';
import { newManifest, readManifest, sessionDir, setStage, writeManifest } from '../manifest.ts';
import type { PipelineConfig, SessionManifest } from '../types.ts';

/** Finds VODs with no manifest yet and creates one for each. Does not download. */
export async function discover(config: PipelineConfig): Promise<SessionManifest[]> {
  const found: SessionManifest[] = [];
  for (const vod of await listVods(config.twitchChannel)) {
    if (await readManifest(config.dataDir, vod.id)) continue;
    const m = newManifest({
      vodId: vod.id,
      twitchUrl: vod.url,
      title: vod.title,
      streamedAt: vod.timestamp ? new Date(vod.timestamp * 1000).toISOString() : new Date().toISOString(),
      durationSec: vod.duration,
    });
    await writeManifest(config.dataDir, m);
    found.push(m);
  }
  return found;
}

export async function fetchSource(config: PipelineConfig, m: SessionManifest): Promise<void> {
  const out = path.join(sessionDir(config.dataDir, m.vodId), 'source.mp4');
  setStage(m, 'fetch', 'running');
  await writeManifest(config.dataDir, m);
  try {
    await downloadVod(m.twitchUrl, out);
    m.sourceFile = out;
    await removeLeftovers(sessionDir(config.dataDir, m.vodId));
    m.durationSec = await probeDuration(out);
    setStage(m, 'fetch', 'done');
  } catch (err) {
    setStage(m, 'fetch', 'failed', String(err));
    throw err;
  } finally {
    await writeManifest(config.dataDir, m);
  }
}
