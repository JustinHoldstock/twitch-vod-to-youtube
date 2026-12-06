import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { SessionManifest, StageName, StageStatus } from './types.ts';

const STAGES: StageName[] = ['fetch', 'segment', 'score', 'render', 'upload'];

export function sessionDir(dataDir: string, vodId: string): string {
  return path.join(dataDir, 'sessions', vodId);
}

export function newManifest(init: Pick<SessionManifest, 'vodId' | 'twitchUrl' | 'title' | 'streamedAt' | 'durationSec'>): SessionManifest {
  const now = new Date().toISOString();
  const stages = Object.fromEntries(STAGES.map((s) => [s, { status: 'pending' as StageStatus, updatedAt: now }])) as SessionManifest['stages'];
  return { ...init, stages, segments: [], highlights: [], outputs: [] };
}

export async function readManifest(dataDir: string, vodId: string): Promise<SessionManifest | undefined> {
  try {
    return JSON.parse(await readFile(path.join(sessionDir(dataDir, vodId), 'manifest.json'), 'utf8'));
  } catch {
    return undefined;
  }
}

export async function writeManifest(dataDir: string, m: SessionManifest): Promise<void> {
  const dir = sessionDir(dataDir, m.vodId);
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, 'manifest.json'), JSON.stringify(m, null, 2) + '\n');
}

export function setStage(m: SessionManifest, stage: StageName, status: StageStatus, error?: string): void {
  m.stages[stage] = { status, updatedAt: new Date().toISOString(), ...(error ? { error } : {}) };
}

export async function listSessions(dataDir: string): Promise<string[]> {
  try {
    return (await readdir(path.join(dataDir, 'sessions'))).sort();
  } catch {
    return [];
  }
}
