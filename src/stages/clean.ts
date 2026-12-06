import { readdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { sessionDir, writeManifest } from '../manifest.ts';
import type { PipelineConfig, SessionManifest } from '../types.ts';

/**
 * Deletes a session's video and working files once its videos are live, so the Mac
 * keeps scripts and tools, not video. Only manifest.json stays, which also stops
 * discover from picking the VOD up again.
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
}
