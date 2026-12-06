import type { Highlight, Segment } from '../types.ts';
import type { OcrRead } from './keyframe-ocr.ts';

/**
 * Gears E-Day ribbons. They pop up bottom right for about 5 seconds with a caps title
 * and a one line description, e.g. "PERSISTENT PRECISION / Headshot killed 3 enemies in a row".
 */

/** Bottom-right ribbon area of a 1280x720 frame, prepared for tesseract. */
export const RIBBON_OCR_FILTER = 'crop=500:300:780:420,format=gray,negate,scale=1000:-1';

export interface Ribbon {
  t: number;
  name: string;
  desc: string;
  weight: number;
}

const TITLE = /\b([A-Z][A-Z'!]{2,}(?: [A-Z][A-Z'!]{1,}){0,3})\b/g;
const DESC = /[A-Z][a-z]+(?: [A-Za-z0-9,'-]+){3,}/;

/**
 * Kills, streaks, headshots and executions count most. Energy and objective ribbons count a little.
 * End of match awards ("had the most", "died the least") and challenge unlocks are not moments, so they get 0.
 */
export function ribbonWeight(desc: string): number {
  const d = desc.toLowerCase();
  if (/had t\S* most|the least|on your squad|challenge|unlock|scoreboard|completed a wave/.test(d)) return 0;
  if (/kill|execut|headshot|enem|in a row|multi|chainsaw|gib/.test(d)) {
    const n = Number(d.match(/(\d+)\s*(?:enem|kill)/)?.[1] ?? 1);
    return 3 + Math.min(Math.max(n - 1, 0), 5);
  }
  if (/reviv|rescue|save/.test(d)) return 2;
  return 1;
}

export function parseRibbon(read: OcrRead): Ribbon | undefined {
  for (const m of read.text.matchAll(TITLE)) {
    const name = m[1]!;
    if (name.replace(/[^A-Z]/g, '').length < 5) continue;
    const after = read.text.slice(m.index! + name.length, m.index! + name.length + 40);
    const d = after.match(DESC);
    if (!d) continue;
    const desc = d[0].replace(/\s+/g, ' ').trim();
    return { t: read.t, name, desc, weight: ribbonWeight(desc) };
  }
  return undefined;
}

function words(s: string): Set<string> {
  return new Set(s.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 3 || /^\d+$/.test(w)));
}

/** Share of the smaller word set found in the other. OCR garbles a letter or two, not whole words. */
function overlap(a: string, b: string): number {
  const wa = words(a);
  const wb = words(b);
  const small = wa.size <= wb.size ? wa : wb;
  const big = small === wa ? wb : wa;
  if (!small.size) return 0;
  let hit = 0;
  for (const w of small) if (big.has(w)) hit++;
  return hit / small.size;
}

/**
 * One event per ribbon on screen. Reads within 8 seconds whose names or descriptions
 * mostly match are the same ribbon. Zero weight ribbons are dropped.
 */
export function dedupeRibbons(ribbons: Ribbon[]): Ribbon[] {
  const out: Ribbon[] = [];
  for (const r of ribbons) {
    if (r.weight <= 0) continue;
    const dup = out.some((o) => r.t - o.t <= 8 && (overlap(o.name, r.name) >= 0.5 || overlap(o.desc, r.desc) >= 0.8));
    if (!dup) out.push(r);
  }
  return out;
}

export interface HighlightOptions {
  /** Ribbons this close together are one moment. */
  clusterGapSec: number;
  /** Seconds kept before the first ribbon, since the action comes before the payoff. */
  leadSec: number;
  tailSec: number;
  maxSec: number;
}

export const DEFAULT_HIGHLIGHT_OPTIONS: HighlightOptions = { clusterGapSec: 20, leadSec: 20, tailSec: 4, maxSec: 60 };

/**
 * Groups ribbons into moments and scores them.
 * `loudness(start, end)` gives a game audio bonus, roughly how far above the night's normal level it is.
 */
export function ribbonHighlights(
  ribbons: Ribbon[],
  segments: Segment[],
  loudness: (start: number, end: number) => number,
  opts: HighlightOptions = DEFAULT_HIGHLIGHT_OPTIONS,
): Highlight[] {
  const out: Highlight[] = [];
  for (const seg of segments) {
    const inSeg = ribbons.filter((r) => r.t >= seg.start && r.t <= seg.end);
    let group: Ribbon[] = [];
    const flush = () => {
      if (!group.length) return;
      const end = Math.min(seg.end, group[group.length - 1]!.t + opts.tailSec);
      const start = Math.max(seg.start, group[0]!.t - opts.leadSec, end - opts.maxSec);
      const ribbonScore = group.reduce((s, r) => s + r.weight, 0);
      const audio = loudness(start, end);
      out.push({
        start,
        end,
        score: Math.round((ribbonScore + audio) * 100) / 100,
        reasons: [...group.map((r) => `${r.name}: ${r.desc}`), `audio +${audio.toFixed(2)}`],
        segmentIndex: seg.index,
      });
      group = [];
    };
    for (const r of inSeg) {
      if (group.length && r.t - group[group.length - 1]!.t > opts.clusterGapSec) flush();
      group.push(r);
    }
    flush();
  }
  return out.sort((a, b) => b.score - a.score);
}
