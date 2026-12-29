import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { ROOT } from '../config.ts';
import type { Segment } from '../types.ts';
import type { OcrRead } from './keyframe-ocr.ts';
import { EXACT_GAP_SEC, killEvents, killSteps, type WzEvent } from './warzone.ts';

/**
 * Kill cards. Every kill puts a card bottom center with a running count ("5TH KILL"), and streaks add a medal
 * above it ("TRIPLE KILL"). Both are for the player's own kills only, so they date kills far better than the
 * small counter top right. scripts/python/kill_cards.py finds and reads them, this file turns reads into kills.
 */

export interface CardRead {
  t: number;
  /** OCR reads of the card label. Missing when only a medal was on screen. */
  reads?: string[];
  medal?: string;
}

/** Runs the reader over the match ranges. Resumable, 'partial' when the budget ran out. */
export async function readKillCards(
  src: string,
  dir: string,
  startTime: number,
  ranges: { start: number; end: number }[],
  deadline: number,
): Promise<CardRead[] | 'partial'> {
  const script = path.join(ROOT, 'scripts', 'python', 'kill_cards.py');
  const args = ranges.map((r) => `${r.start}-${r.end}`);
  // install.sh puts Python packages the shell is missing in vendor/py.
  const env = { ...process.env, PYTHONPATH: [path.join(ROOT, 'vendor', 'py'), process.env.PYTHONPATH].filter(Boolean).join(path.delimiter) };
  const { stdout } = await promisify(execFile)('python3', [script, src, dir, String(startTime), String(deadline / 1000), ...args], { maxBuffer: 1 << 24, env }).catch((err) => {
    if (/No module named/.test(String(err))) throw new Error('score: Python packages missing (numpy, pillow). Run ./install.sh once, then score again.');
    throw err;
  });
  if (!/done/.test(stdout)) return 'partial';
  const out: CardRead[] = [];
  for (const r of ranges) {
    for (let c = r.start; c < r.end; c += 600) {
      const name = `${Math.round(c)}-${Math.round(c + Math.min(600, r.end - c))}.json`;
      out.push(...(JSON.parse(await readFile(path.join(dir, name), 'utf8')) as CardRead[]));
    }
  }
  return out.sort((a, b) => a.t - b.t);
}

function suffix(n: number): string {
  if (n % 100 >= 11 && n % 100 <= 13) return 'TH';
  return n % 10 === 1 ? 'ST' : n % 10 === 2 ? 'ND' : n % 10 === 3 ? 'RD' : 'TH';
}

/** Folds letters and digits that OCR mixes up on this font (S and 5, I and 1, H and N, O and D). */
function fold(s: string): string {
  return s.toUpperCase().replace(/[^A-Z0-9]/g, '').replace(/[IL|]/g, '1').replace(/S/g, '5').replace(/[ODQ]/g, '0').replace(/[NKR]/g, 'H').replace(/Z/g, '2');
}

function editDistance(a: string, b: string): number {
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[b.length]!;
}

/** How badly the reads of one card fit kill number n. 0 is a clean read. */
function misfit(reads: string[], n: number): number {
  const want = `${n}${suffix(n)} KILL`;
  const costs = reads.map((r) => editDistance(fold(r), fold(want)) + (r.startsWith(String(n)) && !/^\d/.test(r.slice(String(n).length)) ? 0 : 0.5));
  return Math.min(...costs);
}

/**
 * The counter top right backs up a number when it shows it in the next half minute. That settles labels that read
 * equally well as two numbers. Tesseract drops the thin 1 of two digit counts.
 */
const SUPPORT_SEC = 30;
const SUPPORT_BONUS = 2;
function support(counter: { t: number; v: number }[], t: number, n: number): number {
  const near = counter.filter((r) => r.t >= t && r.t <= t + SUPPORT_SEC);
  if (near.length < 2) return 0;
  return (SUPPORT_BONUS * near.filter((r) => r.v === n || (n >= 10 && r.v === n - 10)).length) / near.length;
}

/** Dropping a card as a false find costs this much, so a card that fits no number is left out. */
const DROP_COST = 6;
/** Small cost per kill number jumped over, so a gap needs a reason. */
const SKIP_COST = 0.3;
/** One card can show on two keyframes in a row. */
const SAME_CARD_SEC = 4;
const MAX_KILLS = 60;

/**
 * Numbers the cards of one match. Single reads are noisy ("16TH" for 10TH, "STH" for 5TH), but the count only goes up,
 * so the best fitting rising sequence over all cards settles them: "16TH" between 9 and 11 is 10.
 */
export function numberCards(cards: CardRead[], counter: { t: number; v: number }[] = []): { t: number; n: number }[] {
  const list = cards.filter((c): c is CardRead & { reads: string[] } => !!c.reads?.length);
  type Node = { cost: number; t: number; path: { t: number; n: number }[] };
  // best[n]: cheapest way to explain the cards so far with n as the last number.
  let best = new Map<number, Node>([[0, { cost: 0, t: -Infinity, path: [] }]]);
  for (const c of list) {
    const next = new Map<number, Node>();
    const put = (n: number, node: Node) => {
      const old = next.get(n);
      if (!old || node.cost < old.cost) next.set(n, node);
    };
    for (const [n, node] of best) put(n, { ...node, cost: node.cost + DROP_COST });
    for (let n = 1; n <= MAX_KILLS; n++) {
      const raw = misfit(c.reads, n);
      if (raw >= DROP_COST) continue;
      const fit = raw - support(counter, c.t, n);
      for (const [p, node] of best) {
        if (p < n) put(n, { cost: node.cost + fit + SKIP_COST * (n - p - 1), t: c.t, path: [...node.path, { t: c.t, n }] });
        else if (p === n && c.t - node.t <= SAME_CARD_SEC) put(n, { ...node, cost: node.cost + fit, t: c.t });
      }
    }
    best = next;
  }
  return [...best.values()].sort((a, b) => a.cost - b.cost)[0]?.path ?? [];
}

/**
 * One event per kill. Cards date kills directly. Kills whose card fell between keyframes are filled in from the counter
 * top right, which the numbered cards on both sides keep honest. A match with no readable card falls back to the counter alone.
 */
export function killTimeline(cards: CardRead[], counter: OcrRead[], segments: Segment[]): WzEvent[] {
  const out: WzEvent[] = [];
  for (const seg of segments) {
    // After the result banner there is only the killcam and the exfil scene.
    const until = Math.min(seg.end, seg.resultAt ?? Infinity);
    const reads = counter
      .filter((r) => r.t >= seg.start && r.t <= until)
      .map((r) => ({ t: r.t, v: Number(r.text.replace(/\s/g, '') || NaN) }))
      .filter((r) => Number.isInteger(r.v) && r.v < 100);
    const nums = numberCards(cards.filter((c) => c.t >= seg.start && c.t <= until), reads);
    if (!nums.length) {
      out.push(...killEvents(counter.filter((r) => r.t <= until), [seg]));
      continue;
    }
    const kill = (n: number, t: number, from: number, exact: boolean) => out.push({ t, kind: 'kill', detail: `#${n}`, weight: 3, from, exact });

    let prev = { t: seg.start, n: 0 };
    for (const c of nums) {
      // Inside a gap the counter can only show prev.n to c.n. Tesseract drops the thin 1 of two digit counts.
      const inGap = reads
        .filter((r) => r.t > prev.t && r.t < c.t)
        .map((r) => ({ t: r.t, v: [r.v, r.v + 10].find((v) => v >= prev.n && v <= c.n) }))
        .filter((r): r is { t: number; v: number } => r.v !== undefined);
      let from = prev.t;
      let lastT = prev.t;
      for (let n = prev.n + 1; n < c.n; n++) {
        const i = inGap.findIndex((r, k) => r.v >= n && (k === inGap.length - 1 ? c.t - r.t <= 14 : inGap[k + 1]!.v >= n));
        const t = i >= 0 ? inGap[i]!.t : c.t;
        const before = inGap.filter((r) => r.t < t && r.v < n).at(-1);
        from = Math.max(from, before?.t ?? prev.t);
        // Several kills filled in at one read happened at unknown times, so only the first can be called exact.
        kill(n, t, from, t - from <= EXACT_GAP_SEC && t !== lastT && t !== c.t);
        lastT = t;
      }
      kill(c.n, c.t, Math.max(prev.t, c.t - 2), true);
      prev = c;
    }
    // Kills after the last card that was read. Only one step at a time: a jump here is more likely a misread than missed cards.
    out.push(...killSteps(reads.filter((r) => r.t > prev.t), prev.n, prev.t, 14, 2, 1));
  }
  return out.sort((a, b) => a.t - b.t);
}

const MULTI: Record<string, number> = { 'DOUBLE KILL': 4, 'TRIPLE KILL': 8, 'QUAD KILL': 12 };

/** Medals as events. The same medal on neighbouring keyframes is one medal. */
export function medalEvents(cards: CardRead[]): WzEvent[] {
  const out: WzEvent[] = [];
  for (const c of cards) {
    if (!c.medal) continue;
    const last = out.findLast((e) => e.detail === c.medal);
    if (last && c.t - last.t <= 6) continue;
    out.push({ t: c.t, kind: 'medal', detail: c.medal, weight: MULTI[c.medal] ?? 2 });
  }
  return out;
}
