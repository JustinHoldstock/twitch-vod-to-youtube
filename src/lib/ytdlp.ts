import path from 'node:path';
import { ROOT } from '../config.ts';
import { run } from './exec.ts';

const env = { PYTHONPATH: path.join(ROOT, 'vendor', 'py') };

export interface VodInfo { id: string; url: string; title: string; timestamp?: number; duration?: number }

/** Lists past broadcasts (not highlights or uploads) for a channel, newest first. */
export async function listVods(channel: string): Promise<VodInfo[]> {
  const url = `https://www.twitch.tv/${channel}/videos?filter=archives&sort=time`;
  const { stdout } = await run('python3', ['-m', 'yt_dlp', '--flat-playlist', '--dump-json', url], { env });
  return stdout.trim().split('\n').filter(Boolean).map((line) => {
    const j = JSON.parse(line);
    return { id: String(j.id).replace(/^v/, ''), url: j.url ?? j.webpage_url, title: j.title ?? '', timestamp: j.timestamp, duration: j.duration };
  });
}

/**
 * Downloads a VOD. Safe to call repeatedly: yt-dlp keeps a .part file and resumes,
 * which matters because each shell call on the desktop is capped at about 3 minutes.
 */
export async function downloadVod(url: string, outFile: string): Promise<void> {
  await run('python3', ['-m', 'yt_dlp', '-f', 'best', '--continue', '--no-overwrites', '-o', outFile, url], { env });
}
