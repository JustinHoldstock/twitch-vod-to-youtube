import type { Segment } from '../types.ts';

/**
 * Gears of War: E-Day screen detection from OCR of three crops of a 1280x720 frame:
 * top-left header, top-center banner, and the loading screen title.
 * Tuned on Horde Siege footage (a sample Horde Siege VOD).
 */

/** ffmpeg filter that builds the stacked OCR image from one 1280x720 frame. */
export const GEARS_OCR_FILTER = [
  'split=3[a][b][c]',
  '[a]crop=700:95:0:0[a1]',
  '[b]crop=400:45:440:95,pad=700:45[b1]',
  '[c]crop=670:80:230:500,pad=700:80[c1]',
  '[a1][b1][c1]vstack=3,format=gray,negate,scale=1400:-1',
].join(';');

export type FrameState = 'results' | 'countdown' | 'lobby' | 'menu' | 'play';

export interface FrameRead {
  t: number;
  text: string;
}

export interface StateFrame extends FrameRead {
  state: FrameState;
}

// OCR misreads "RESULTS" as "RESLLTS" and similar, so match loosely.
const RESULTS = /MISSION\s*RES|RES[UL]{2}TS/;
const COUNTDOWN = /ABOUT\s*TO\s*START/;
// The squad lobby. Seeing it means nobody is in a mission.
const LOBBY = /NOT\s*READY|EDIT\s*CLASS|SEASON\s*2/;
// Other menus. Some show up mid-mission (settings, MVP and victory screens), so they never end a match.
const MENU = /SIEGE|CLASSES|CHALLENGES|BARRACKS|BANNERS|SETTINGS|CUSTOMI|CAMPAIGN|VERSUS|PRACTICE/;

export function classify(text: string): FrameState {
  const up = text.toUpperCase();
  if (RESULTS.test(up)) return 'results';
  if (COUNTDOWN.test(up)) return 'countdown';
  if (LOBBY.test(up)) return 'lobby';
  if (MENU.test(up)) return 'menu';
  return 'play';
}

/** True if the frames look like Gears at all. */
export function looksLikeGears(frames: StateFrame[]): boolean {
  return frames.some((f) => f.state === 'results' || f.state === 'countdown');
}

/** "HORDE SIEGE - WILD WILD WRETCH" on the results screen becomes "Wild Wild Wretch". */
function missionName(text: string): string | undefined {
  const m = text.toUpperCase().match(/SIEGE\s*[-\u2013\u2014]\s*([A-Z'\- ]{3,}?)\s*MISSION/);
  if (!m?.[1]) return undefined;
  return m[1].trim().toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());
}

export interface SegmentOptions {
  /** Seconds of results screen kept after it first shows. */
  resultsTailSec: number;
  /** Consecutive lobby frames that mean the squad left the mission. */
  lobbyRunToEnd: number;
  /** Consecutive play frames with no countdown that still count as a match start. */
  playRunToStart: number;
  /** A countdown this soon after a fallback start moves the start to the countdown. */
  countdownGraceSec: number;
  minMatchSec: number;
}

export const DEFAULT_SEGMENT_OPTIONS: SegmentOptions = {
  resultsTailSec: 12,
  lobbyRunToEnd: 3,
  playRunToStart: 60,
  countdownGraceSec: 240,
  minMatchSec: 180,
};

function mostCommon(names: string[]): string | undefined {
  const counts = new Map<string, number>();
  for (const n of names) counts.set(n, (counts.get(n) ?? 0) + 1);
  return [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
}

/**
 * Pairs starts and ends into matches.
 * Start: the "mission is about to start" banner, or a long stretch of gameplay with no banner seen.
 * End: the "mission results" screen, or the squad lobby with no results (left early).
 * Settings, MVP and victory screens inside a mission are ignored.
 */
export function findGearsMatches(frames: StateFrame[], opts: SegmentOptions = DEFAULT_SEGMENT_OPTIONS): Segment[] {
  const out: Segment[] = [];
  let start: number | undefined;
  let fallbackStart = false;
  let lastPlay = 0;
  let lobbyRun = 0;
  let playRun: StateFrame[] = [];

  const push = (end: number, label: string) => {
    if (start !== undefined && end - start >= opts.minMatchSec) {
      out.push({ index: out.length, game: 'gears-e-day', kind: 'match', start, end, label });
    }
    start = undefined;
    lobbyRun = 0;
    playRun = [];
  };

  for (let i = 0; i < frames.length; i++) {
    const f = frames[i]!;
    if (start === undefined) {
      if (f.state === 'countdown') {
        start = Math.max(0, f.t - 2);
        fallbackStart = false;
        lastPlay = f.t;
        continue;
      }
      if (f.state === 'play') {
        playRun.push(f);
        if (playRun.length >= opts.playRunToStart) {
          start = Math.max(0, playRun[0]!.t - 2);
          fallbackStart = true;
          lastPlay = f.t;
        }
      } else {
        playRun = [];
      }
      continue;
    }

    if (f.state === 'countdown' && fallbackStart && f.t - start <= opts.countdownGraceSec) {
      start = Math.max(0, f.t - 2);
      fallbackStart = false;
    }
    if (f.state === 'results') {
      // Read the mission name from every results frame in this run and keep the most common read.
      const names: string[] = [];
      let j = i;
      while (j < frames.length && frames[j]!.state !== 'lobby' && frames[j]!.t - f.t < 90) {
        if (frames[j]!.state === 'results') {
          const n = missionName(frames[j]!.text);
          if (n) names.push(n);
        }
        j++;
      }
      const name = mostCommon(names);
      push(f.t + opts.resultsTailSec, name ? `Horde Siege: ${name}` : 'Horde Siege');
      i = j - 1;
      continue;
    }
    if (f.state === 'lobby') {
      lobbyRun++;
      if (lobbyRun >= opts.lobbyRunToEnd) push(lastPlay + 2, 'Horde Siege (left early)');
      continue;
    }
    lobbyRun = 0;
    if (f.state === 'play' || f.state === 'countdown') lastPlay = f.t;
  }
  if (start !== undefined) push(lastPlay + 2, 'Horde Siege (stream ended)');
  return out;
}
