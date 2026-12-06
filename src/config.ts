import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { PipelineConfig } from './types.ts';

export const ROOT = path.resolve(import.meta.dirname, '..');

export async function loadConfig(): Promise<PipelineConfig> {
  const file = path.join(ROOT, 'config', 'pipeline.json');
  const config = JSON.parse(await readFile(file, 'utf8')) as PipelineConfig;
  if (!config.twitchChannel) throw new Error(`Set twitchChannel in ${file}`);
  config.dataDir = path.resolve(ROOT, config.dataDir);
  return config;
}
