import type { Highlight, Segment } from '../types.ts';
import type { OcrRead } from './keyframe-ocr.ts';

/**
 * Warzone screen detection from OCR of four crops of a 1280x720 frame:
 * the top band (location, lobby headers), the popup row under it (Enemy Downed and friends, top right),
 * the center (banners, unlocks, placement) and the kill feed (mid left).
 * Tuned on Casual Battle Royale, Hajin (a sample Warzone VOD).
 */

/** ffmpeg filter that builds the stacked OCR image from one 1280x720 frame. */
export const WARZONE_OCR_FILTER = [
  'split=4[a][b][c][d]',
  // Top band: location, KILLCAM, SPECTATING, FINAL KILL, lobby logo.
  '[a]crop=1280:70:0:0[a1]',
  // Popup row: ENEMY DOWNED, SQUAD WIPED, TEAMMATE REVIVED (top right), MAP & MODE STATS in the lobby.
  '[b]crop=1280:95:0:72[b1]',
  // Center and kill feed: placement banners (2ND PLACE, ENEMY VICTORY), unlocks, XP, the feed mid left.
  '[c]crop=1280:353:0:167[c1]',
  // Lobby mode title (CASUAL BATTLE ROYALE), bottom left.
  '[d]crop=700:70:0:550,pad=1280:70[d1]',
  '[a1][b1][c1][d1]vstack=4,format=gray,negate,scale=1600:-1',
].join(';');


export type WzState = 'lobby' | 'deploy' | 'end' | 'play';

// Lobby screens. "MAP & MODE STATS" sits top right of the mode card; LOADOUTS and EDIT CUSTOM CLASS only show before a match.
// In-match loadout drops show SELECT CLASS, so that one is not a lobby marker.
// The rest are the loadout menus between matches. Without them a few minutes of gunsmith time counts as play and ends up in the cut.
const LOBBY =
  /MAP\s*&?\s*MODE|MODE\s*STATS|LOADOUTS|EDIT\s*CUSTOM|CREATE\s*A\s*CLASS|SELECT\s*(?:MUZZLE|OPTIC|BARREL|MAGAZINE|STOCK|LASER|UNDER|AMMUN|REAR|PRIMARY|SECONDARY)|WEAPON\s*UNLOCKS|PROGRESSION|BATTLE\s*PASS/;
// The plane: "CHOOSE A LANDING ZONE", "ENTERING THE WARZONE".
// Some modes skip the plane: the SELECT CLASS screen right after the lobby is the start (Casual BR on Hajin, Dec 7 2026).
const DEPLOY = /LANDING\s*ZONE|ENTERING\s*THE\s*WAR|SELECT\s*CLASS/;
// End of match screen: placement or ENEMY VICTORY over a stats row (KILLS, E/D RATIO, DAMAGE).
const PLACE = /\b(\d{1,2})\W{0,2}(?:ST|ND|RD|TH)\s*PLACE/;
// A win shows VICTORY over CONTRACTS / KILLS / DEATHS / ASSISTS / TOTAL DAMAGE, under a MATCH SUMMARY tab.
// Some matches show the AFTER ACTION REPORT ("PLACED 9TH") instead of the MATCH SUMMARY. OCR garbles both words and the digit.
const END = /\d{1,2}\s*(?:ST|ND|RD|TH)\s*PLACE|ENEMY\s*VICTORY|KILLS\s*E?\/?D\s*RATI|D\s*RATI\w*\s*DAMAGE|MATCH\s*SUMMARY|TOTAL\s*DAMAGE|ACTION\s*REP|PLACED\s*\w{1,2}\s*(?:ST|ND|RD|TH)\b/;
// Placement on the AFTER ACTION REPORT, read from a full-resolution crop only. The stacked keyframe OCR turns 9TH into STH or 8TH.
const AAR_PLACE = /PLACED\s*(\d{1,2})\s*(?:ST|ND|RD|TH)/;

// The match summary header, "HAJIN / QUADS / 28.12.2026". Nothing else in the game shows a full date, and it reads well when the stylised result does not.
const SUMMARY_DATE = /\b\d{1,2}[./]\d{1,2}[./]20\d{2}\b/;
/** Screens that come after the result banner, so the result itself is further back. */
const AFTER_RESULT = /MATCH\s*SUMMARY|TOTAL\s*DAMAGE|ACTION\s*REP|PLACED\s*\w{1,2}/;

export function classifyWz(text: string): WzState {
  const up = text.toUpperCase();
  if (END.test(up) || SUMMARY_DATE.test(up)) return 'end';
  if (DEPLOY.test(up)) return 'deploy';
  if (LOBBY.test(up)) return 'lobby';
  return 'play';
}

/** True when an end frame is the result banner itself, not a screen that follows it. */
function isResultFrame(text: string): boolean {
  const up = text.toUpperCase();
  return (PLACE.test(up) || /ENEMY\s*VICTORY/.test(up)) && !AFTER_RESULT.test(up) && !SUMMARY_DATE.test(up);
}

export interface WzFrame extends OcrRead {
  state: WzState;
}

export function looksLikeWarzone(frames: WzFrame[]): boolean {
  return frames.some((f) => f.state === 'deploy' || f.state === 'end');
}

/** 1 for a win, 2 for second, and so on. Undefined when the end screen showed ENEMY VICTORY or no placement was read (never guess: look at the frame). */
export function placementOf(texts: string[]): number | undefined {
  const places: number[] = [];
  const wins: number[] = [];
  for (const t of texts) {
    const up = t.toUpperCase();
    const m = up.match(PLACE);
    if (m) places.push(Number(m[1]));
    else if (/VICTORY/.test(up.replace(/\s+/g, '')) && !/ENEMY/.test(up)) wins.push(1);
  }
  // The banner flashes VICTORY before it settles on "2ND PLACE", so a read placement beats a VICTORY read.
  let reads = places.length ? places : wins;
  if (!reads.length) {
    // OCR sometimes drops the digit ("GND PLACE"). The suffix still says 2nd or 3rd.
    for (const t of texts) {
      const up = t.toUpperCase();
      if (/[^A-Z]?\wND\W{0,2}PLACE/.test(up)) reads = [...reads, 2];
      else if (/[^A-Z]?\wRD\W{0,2}PLACE/.test(up)) reads = [...reads, 3];
      // A for 4 and B for 8 are the lookalikes OCR gives. S is left alone: it could be a 5 or a 9, so that one gets read by eye.
      else if (/(?:^|[^A-Z])ATH\W{0,2}PLACE/.test(up)) reads = [...reads, 4];
      else if (/(?:^|[^A-Z])BTH\W{0,2}PLACE/.test(up)) reads = [...reads, 8];
    }
  }
  if (!reads.length) return undefined;
  const counts = new Map<number, number>();
  for (const r of reads) counts.set(r, (counts.get(r) ?? 0) + 1);
  return [...counts.entries()].sort((a, b) => b[1] - a[1])[0]![0];
}

/**
 * The result banner in the middle of the screen (2ND PLACE, VICTORY, or ENEMY over VICTORY on two lines), on its own for OCR.
 * It is thin, wide spaced and huge, so it is thresholded and shrunk before tesseract sees it. On screen for about 6 seconds,
 * before the killcam, the exfil scene and the match summary. Use with psm 6.
 */
export const RESULT_OCR_FILTER = "crop=1280:230:0:255,format=gray,lut=y='if(gt(val,190),0,255)',scale=640:115";
/** How far before a match end the result banner can sit. */
export const RESULT_LOOKBACK_SEC = 90;

export interface MatchResult {
  /** When the banner was first read. */
  t: number;
  /** Undefined when the banner said ENEMY VICTORY. */
  place?: number;
}

/** Place from one banner read, 0 for ENEMY VICTORY, undefined when it is not the banner. */
function bannerKey(text: string): number | undefined {
  const s = text.toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (/^V[I1]CTORY/.test(s)) return 1;
  if (/ENEMY.{0,2}V[I1]CT/.test(s)) return 0;
  const m = s.match(/([A-Z0-9]{0,3})(ST|ND|RD|TH)PLA/);
  if (!m) return undefined;
  const digits = m[1]!.match(/\d{1,2}$/)?.[0];
  // The suffix has to fit the number. "38RD" is a stray stroke in front of 3RD.
  for (const d of digits ? [digits, digits.slice(-1)] : []) if (placeLabel(Number(d)).toUpperCase() === `${Number(d)}${m[2]} PLACE`) return Number(d);
  if (m[1]!.length <= 1 && m[2] === 'ND') return 2;
  if (m[1]!.length <= 1 && m[2] === 'RD') return 3;
  if (m[1] === 'A' && m[2] === 'TH') return 4;
  return undefined;
}

/** Reads the banner out of centre crops around one match end. Majority of the reads wins. */
export function resultFromBanner(reads: OcrRead[], end: number): MatchResult | undefined {
  const found = reads
    .filter((r) => r.t >= end - RESULT_LOOKBACK_SEC && r.t <= end + 2)
    .map((r) => ({ t: r.t, key: bannerKey(r.text) }))
    .filter((r): r is { t: number; key: number } => r.key !== undefined);
  if (!found.length) return undefined;
  const counts = new Map<number, number>();
  for (const f of found) counts.set(f.key, (counts.get(f.key) ?? 0) + 1);
  const key = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]![0];
  const t = found.find((f) => f.key === key)!.t;
  return key === 0 ? { t } : { t, place: key };
}

/** Squads left (first counter top right), same size and treatment as the kill counter. */
export const SQUADS_OCR_FILTER = 'crop=40:24:1156:40,format=gray,scale=200:-1,negate';

/**
 * ENEMY VICTORY does not say our place. If our squad was still in it with 2 squads left right up to that banner, we came 2nd.
 * Needs at least 3 reads of 2 in the last 20 seconds and more of them than of anything else.
 */
export function secondBySquadsLeft(reads: OcrRead[], bannerT: number): boolean {
  const v = reads.filter((r) => r.t >= bannerT - 20 && r.t < bannerT).map((r) => r.text.replace(/\s/g, '')).filter((s) => /^\d{1,2}$/.test(s));
  const twos = v.filter((s) => s === '2').length;
  return twos >= 3 && twos > v.length / 2;
}

/** Placement from AFTER ACTION REPORT crops ("PLACED 9TH"). Majority vote, undefined when nothing read. */
export function placementFromAar(texts: string[]): number | undefined {
  const counts = new Map<number, number>();
  for (const t of texts) {
    const m = t.toUpperCase().match(AAR_PLACE);
    if (m) counts.set(Number(m[1]), (counts.get(Number(m[1])) ?? 0) + 1);
  }
  if (!counts.size) return undefined;
  return [...counts.entries()].sort((a, b) => b[1] - a[1])[0]![0];
}

export function placeLabel(p: number | undefined): string {
  if (p === undefined) return 'placement not read';
  if (p === 1) return 'win';
  const suffix = p % 10 === 1 && p !== 11 ? 'st' : p % 10 === 2 && p !== 12 ? 'nd' : p % 10 === 3 && p !== 13 ? 'rd' : 'th';
  return `${p}${suffix} place`;
}

export interface WzSegmentOptions {
  /** Seconds kept after the end screen first shows, so the placement banner is in the cut. */
  endTailSec: number;
  /** Consecutive lobby frames that mean the match is over (no end screen seen). */
  lobbyRunToEnd: number;
  /** How long after the last lobby frame the plane can show and still be the match start. */
  deployGraceSec: number;
  minMatchSec: number;
  /** Seconds before the plane kept at the start. */
  deployLeadSec: number;
}

export const DEFAULT_WZ_SEGMENT_OPTIONS: WzSegmentOptions = {
  endTailSec: 6,
  lobbyRunToEnd: 3,
  deployGraceSec: 300,
  minMatchSec: 180,
  deployLeadSec: 4,
};

/**
 * Pairs starts and ends into matches.
 * Start: the plane (landing zone prompt) after the lobby. If no plane is read within the grace window, the first non-lobby frame.
 * End: the end screen (placement or ENEMY VICTORY with the stats row). If the squad backs out, the lobby.
 * Deaths, the Gulag, killcams and spectating stay inside the match: Warzone has redeploys.
 */
export function findWarzoneMatches(frames: WzFrame[], opts: WzSegmentOptions = DEFAULT_WZ_SEGMENT_OPTIONS): Segment[] {
  const out: Segment[] = [];
  let start: number | undefined;
  let lastLobby = -Infinity;
  let lastPlay = 0;
  let lobbyRun = 0;

  // The stream can start mid match (recording started late). If the first frame is gameplay and an end screen
  // comes before any lobby, we are inside a match from the first frame: start at once. Without this, a loadout
  // drop (SELECT CLASS) a few minutes in is taken as the plane and the opening is cut off.
  const f0 = frames[0];
  const firstEnd = frames.findIndex((f) => f.state === 'end');
  const firstLobby = frames.findIndex((f) => f.state === 'lobby');
  if (f0 && f0.state === 'play' && firstEnd >= 0 && (firstLobby < 0 || firstEnd < firstLobby)) {
    start = f0.t;
    lastPlay = f0.t;
  }

  const push = (end: number, label: string, resultAt?: number) => {
    if (start !== undefined && end - start >= opts.minMatchSec) {
      out.push({ index: out.length, game: 'warzone', kind: 'match', start, end, label, ...(resultAt !== undefined ? { resultAt } : {}) });
    }
    start = undefined;
    lobbyRun = 0;
  };

  for (let i = 0; i < frames.length; i++) {
    const f = frames[i]!;
    if (start === undefined) {
      if (f.state === 'lobby') {
        lastLobby = f.t;
        continue;
      }
      if (f.state === 'deploy') {
        start = Math.max(0, f.t - opts.deployLeadSec);
        lastPlay = f.t;
        continue;
      }
      if (f.state === 'play') {
        // Wait for the plane, unless it never shows (joined mid-match, or OCR missed it).
        // A lobby or plane frame coming up means we are still in menus or the warm-up.
        const next = frames.slice(i + 1).find((g) => g.t - f.t <= opts.deployGraceSec && (g.state === 'deploy' || g.state === 'lobby'));
        if (!next && f.t - lastLobby > 4) {
          start = Math.max(0, f.t - 2);
          lastPlay = f.t;
        }
      }
      continue;
    }

    if (f.state === 'end') {
      // A late screen (summary, action report) means the result banner was missed: segment looks back for it.
      const texts: string[] = [];
      let j = i;
      while (j < frames.length && frames[j]!.t - f.t < 30) {
        if (frames[j]!.state === 'end') texts.push(frames[j]!.text);
        j++;
      }
      const place = placementOf(texts);
      push(f.t + opts.endTailSec, `Casual Battle Royale: ${placeLabel(place)}`, isResultFrame(f.text) ? f.t : undefined);
      // Skip the rest of the post-match screens up to the next lobby or plane.
      while (j < frames.length && frames[j]!.state !== 'lobby' && frames[j]!.state !== 'deploy') j++;
      i = j - 1;
      continue;
    }
    if (f.state === 'lobby') {
      lobbyRun++;
      if (lobbyRun >= opts.lobbyRunToEnd) {
        push(lastPlay + 2, 'Casual Battle Royale (left early)');
        lastLobby = f.t;
      }
      continue;
    }
    lobbyRun = 0;
    lastPlay = f.t;
  }
  if (start !== undefined) push(lastPlay + 2, 'Casual Battle Royale (stream ended)');
  return out;
}

/** Placement read from a segment label, for scoring. */
export function placementFromLabel(label?: string): number | undefined {
  if (!label) return undefined;
  if (/: win$/.test(label)) return 1;
  const m = label.match(/: (\d+)\w\w place/);
  return m ? Number(m[1]) : undefined;
}

// ---------- Highlight events ----------

export type WzEventKind = 'kill' | 'down' | 'elimination' | 'squad-wipe' | 'headshot' | 'vehicle' | 'medal';

export interface WzEvent {
  t: number;
  kind: WzEventKind;
  detail?: string;
  weight: number;
  /** Kill counter events only. The last read at the old count: the kill happened somewhere between `from` and `t`. */
  from?: number;
  /** Kill counter events only. True when the count went up by one and the old count was read within EXACT_GAP_SEC, so `t` is close to the kill. */
  exact?: boolean;
}

/** A counter step is dated well enough to clip when the old count was read this recently. */
export const EXACT_GAP_SEC = 6;
/** A kill read late can still be clipped if the window can reach back this far. Older than that and the clip would miss it. */
export const LATE_KILL_MAX_SEC = 12;
/** Kills that happened before this many seconds into a match are not counted when the first reads already show a count (stream joined mid match). */
const BASELINE_SEC = 30;
/** The starting count is checked against reads up to here. */
const BASELINE_CHECK_SEC = 180;
const BASELINE_LOWER_READS = 4;

/** A moment only counts as a kill if it holds one of these. Downs alone are not kills. */
export function isKillEvidence(e: WzEvent): boolean {
  if (e.kind === 'kill') return e.exact === true || (e.from !== undefined && e.t - e.from <= LATE_KILL_MAX_SEC);
  return e.kind === 'elimination' || e.kind === 'squad-wipe' || e.kind === 'vehicle' || e.kind === 'medal';
}

const EVENT_WEIGHT: Record<WzEventKind, number> = { kill: 3, down: 2, elimination: 1, 'squad-wipe': 6, headshot: 1, vehicle: 5, medal: 2 };

/**
 * The player's own popups. ENEMY DOWNED and SQUAD WIPED pop top right for the player's own downs and wipes only.
 * ELIMINATION and HEADSHOT show in the XP stack. Vehicle and helicopter kills are matched loosely
 * since none showed up in the tuning VOD.
 */
export function parseEvents(read: OcrRead): WzEvent[] {
  const out: WzEvent[] = [];
  const text = read.text;
  // OCR clips the start of ENEMY over snow ("ERGY DOWNED", "eM DOWNED"). TEAMMATE DOWN never says DOWNED.
  // The tac map legend says "downed" in lower case, so the loose form only matches caps.
  const down =
    text.match(/ENEMY\W{0,3}\s*DOWN\w*\W*([A-Z0-9_]{3,}(?:_[A-Z0-9]+)?)?/i) ?? text.match(/\b[A-Z]{0,5}\s?DOWNED\W*([A-Z0-9_]{3,}(?:_[A-Z0-9]+)?)?/);
  if (down) {
    const name = down[1]?.toUpperCase();
    const detail = name && !/^(SQUA|WIPE|TEAM|ELIM|NEW|XP)/.test(name) ? name : undefined;
    out.push({ t: read.t, kind: 'down', detail, weight: EVENT_WEIGHT.down });
  }
  if (/SQUA\w{0,2}\s*WIPE|\bWIPED?\b(?!S)/i.test(text)) out.push({ t: read.t, kind: 'squad-wipe', weight: EVENT_WEIGHT['squad-wipe'] });
  // Uppercase only: lowercase "elimination" is mode and challenge text.
  if (/\bELIMINATION\b/.test(text)) out.push({ t: read.t, kind: 'elimination', weight: EVENT_WEIGHT.elimination });
  if (/\bHEADSHOT\b/.test(text)) out.push({ t: read.t, kind: 'headshot', weight: EVENT_WEIGHT.headshot });
  if (/HELI\w*\s*(?:DESTROY|DOWN)|DESTROY\w*\s*(?:HELI|VEHICLE|CHOPPER)|VEHICLE\s*DESTROY|AIRCRAFT\s*DESTROY/i.test(text)) {
    out.push({ t: read.t, kind: 'vehicle', weight: EVENT_WEIGHT.vehicle });
  }
  return out;
}

/**
 * One event per popup on screen. A popup stays up for several keyframes, so reads of the same kind
 * that follow each other with no gap longer than 4s are one popup, unless a different downed name was read.
 */
export function dedupeEvents(events: WzEvent[]): WzEvent[] {
  const sorted = [...events].sort((a, b) => a.t - b.t);
  const out: WzEvent[] = [];
  const last = new Map<WzEventKind, { ev: WzEvent; seen: number }>();
  for (const e of sorted) {
    const prev = last.get(e.kind);
    const same = prev && e.t - prev.seen <= 4 && !(e.kind === 'down' && e.detail && prev.ev.detail && !similar(e.detail, prev.ev.detail));
    if (same) {
      prev.seen = e.t;
      if (!prev.ev.detail && e.detail) prev.ev.detail = e.detail;
      continue;
    }
    const ev = { ...e };
    out.push(ev);
    last.set(e.kind, { ev, seen: e.t });
  }
  return out;
}

function similar(a: string, b: string): boolean {
  const n = Math.min(a.length, b.length, 5);
  return a.slice(0, n) === b.slice(0, n);
}

export interface WzHighlightOptions {
  clusterGapSec: number;
  leadSec: number;
  tailSec: number;
  maxSec: number;
  /** Seconds of match before the end screen that count as the run-up to a top finish. */
  runUpSec: number;
  /** Placements at or better than this get a run-up candidate. */
  runUpMaxPlace: number;
  /** A kill the counter showed late is dated no further back than this. */
  maxLateSec: number;
}

export const DEFAULT_WZ_HIGHLIGHT_OPTIONS: WzHighlightOptions = {
  clusterGapSec: 15,
  leadSec: 15,
  tailSec: 5,
  maxSec: 60,
  runUpSec: 55,
  runUpMaxPlace: 2,
  maxLateSec: 12,
};

export interface AudioScorer {
  /** Average level of a window above the match median, in standard deviations, floored at 0. */
  loudness(start: number, end: number): number;
  /** True if a sharp spike (explosion-like) sits inside the window. */
  spike(start: number, end: number): boolean;
}

/**
 * Groups events into moments and scores them.
 * A down or vehicle kill with an audio spike next to it counts as an explosive kill and scores extra.
 * Matches that ended in a win or 2nd place get a run-up candidate: the last stretch before the end screen, banner included.
 */
export function warzoneHighlights(
  events: WzEvent[],
  segments: Segment[],
  audio: AudioScorer,
  opts: WzHighlightOptions = DEFAULT_WZ_HIGHLIGHT_OPTIONS,
): Highlight[] {
  const out: Highlight[] = [];
  const describe = (e: WzEvent, explosive: boolean): string =>
    `${e.kind}${e.detail ? ` ${e.detail}` : ''}${explosive ? ' (explosion)' : ''} @${Math.round(e.t)}`;

  for (const seg of segments) {
    const inSeg = events.filter((e) => e.t >= seg.start && e.t <= seg.end);
    const place = placementFromLabel(seg.label);
    let runUp: Highlight | undefined;

    if (place !== undefined && place <= opts.runUpMaxPlace) {
      // seg.end is endTailSec after the end screen first shows, so this keeps the banner.
      // When the banner time is known, end on the banner instead of the summary screen, or the clip is all exfil scene.
      const end = seg.resultAt !== undefined ? Math.min(seg.end, seg.resultAt + 6) : seg.end;
      const start = Math.max(seg.start, end - opts.runUpSec);
      const inside = inSeg.filter((e) => e.t >= start && e.t <= end);
      const evScore = inside.reduce((s, e) => s + e.weight + (audio.spike(e.t - 4, e.t + 1) ? 2 : 0), 0);
      const bonus = place === 1 ? 10 : 7;
      const loud = audio.loudness(start, end);
      runUp = {
        start,
        end,
        score: Math.round((evScore + bonus + loud) * 100) / 100,
        reasons: [`run-up to ${placeLabel(place)}`, ...inside.map((e) => describe(e, audio.spike(e.t - 4, e.t + 1))), `audio +${loud.toFixed(2)}`],
        segmentIndex: seg.index,
      };
      out.push(runUp);
    }

    let group: WzEvent[] = [];
    const flush = () => {
      if (!group.length) return;
      const g = group;
      group = [];
      // Downs alone are not a kill. A moment needs a kill the clip can actually contain.
      if (!g.some(isKillEvidence)) return;
      // Where the action is: a counter step is dated by the last read at the old count, but never reach back more than LATE_KILL_MAX_SEC.
      const lo = (e: WzEvent) => (e.kind === 'kill' && !e.exact ? Math.max(e.from ?? e.t, e.t - opts.maxLateSec) : e.t - 2);
      const focusStart = Math.max(seg.start, Math.min(...g.map(lo)));
      const focusEnd = Math.min(seg.end, g[g.length - 1]!.t + opts.tailSec);
      const end = focusEnd;
      const start = Math.max(seg.start, focusStart - opts.leadSec, end - opts.maxSec);
      // Moments inside the run-up window are already covered by it.
      if (runUp && start < runUp.end && end > runUp.start && end - Math.max(start, runUp.start) > (end - start) / 2) return;
      const inside = events.filter((e) => e.t >= start && e.t <= end);
      let evScore = 0;
      const reasons: string[] = [];
      for (const e of inside) {
        const explosive = (e.kind === 'kill' || e.kind === 'vehicle') && audio.spike(e.t - 4, e.t + 1);
        // A kill read late (counter was hidden) is only worth a little: it may have happened before the clip starts.
        const w = e.kind === 'kill' && !isKillEvidence(e) ? 0.5 : e.weight;
        evScore += w + (explosive ? 2 : 0);
        reasons.push(describe(e, explosive) + (e.kind === 'kill' && e.from !== undefined && !e.exact ? ` (read late, since ${Math.round(e.from)})` : ''));
      }
      // The streak bonus counts only kills dated well. A counter that jumps by 3 at one read is three kills at unknown times.
      const exactKills = inside.filter((e) => e.kind === 'kill' && e.exact).length;
      if (exactKills >= 2) evScore += 2 * (exactKills - 1);
      const evidence = inside.filter(isKillEvidence).length;
      const loud = audio.loudness(start, end);
      out.push({
        start,
        end,
        score: Math.round((evScore + loud) * 100) / 100,
        reasons: [...(exactKills >= 2 ? [`${exactKills} kills`] : []), ...reasons, `audio +${loud.toFixed(2)}`],
        segmentIndex: seg.index,
        killEvidence: evidence,
        focus: [Math.round(focusStart), Math.round(focusEnd)],
      });
    };
    for (const e of inSeg) {
      if (group.length && e.t - group[group.length - 1]!.t > opts.clusterGapSec) flush();
      group.push(e);
    }
    flush();
    addStreaks(out, inSeg, seg, runUp, audio, opts);
  }
  return out.sort((a, b) => b.score - a.score);
}

/** Three or more kills that fit one Short are one moment, even with a quiet stretch in the middle that split them above. */
const STREAK_MIN_KILLS = 3;
const STREAK_LEAD_SEC = 10;

function addStreaks(out: Highlight[], inSeg: WzEvent[], seg: Segment, runUp: Highlight | undefined, audio: AudioScorer, opts: WzHighlightOptions): void {
  // Kills filled in at the same read have no time of their own, so a streak needs three separate ones, but counts them all.
  const kills = inSeg.filter((e) => e.kind === 'kill' && isKillEvidence(e));
  const separate = (r: WzEvent[]) => new Set(r.map((e) => e.t)).size;
  const maxSpan = opts.maxSec - STREAK_LEAD_SEC - opts.tailSec;
  const runs: WzEvent[][] = [];
  for (let i = 0; i < kills.length; i++) {
    const run = kills.slice(i).filter((e) => e.t - kills[i]!.t <= maxSpan);
    if (separate(run) >= STREAK_MIN_KILLS || (run.length >= STREAK_MIN_KILLS && run.every((e) => e.exact))) runs.push(run);
  }
  const span = (r: WzEvent[]) => r[r.length - 1]!.t - r[0]!.t;
  const taken: WzEvent[][] = [];
  for (const r of runs.sort((a, b) => b.length - a.length || span(a) - span(b))) {
    if (taken.some((t) => r[0]!.t <= t[t.length - 1]!.t && r[r.length - 1]!.t >= t[0]!.t)) continue;
    taken.push(r);
    const start = Math.max(seg.start, r[0]!.t - STREAK_LEAD_SEC);
    const end = Math.min(seg.end, r[r.length - 1]!.t + opts.tailSec);
    // Replace the smaller moments this one covers. The run-up to a win stays: it holds the banner.
    for (let i = out.length - 1; i >= 0; i--) {
      const h = out[i]!;
      if (h === runUp || h.segmentIndex !== seg.index) continue;
      if (Math.min(end, h.end) - Math.max(start, h.start) > (h.end - h.start) / 2) out.splice(i, 1);
    }
    const inside = inSeg.filter((e) => e.t >= start && e.t <= end);
    const loud = audio.loudness(start, end);
    const score = inside.reduce((s, e) => s + e.weight, 0) + 3 * r.length + loud;
    out.push({
      start,
      end,
      score: Math.round(score * 100) / 100,
      reasons: [`${r.length} kills in ${Math.round(span(r))}s`, ...inside.map((e) => `${e.kind}${e.detail ? ` ${e.detail}` : ''} @${Math.round(e.t)}`), `audio +${loud.toFixed(2)}`],
      segmentIndex: seg.index,
      killEvidence: inside.filter(isKillEvidence).length,
      focus: [Math.round(r[0]!.t - 2), Math.round(end)],
    });
  }
}

// ---------- Kill counter ----------

/** The kill count, top right (third counter, under the skull). Small at 720p, so it is scaled up for tesseract. */
export const KILLS_OCR_FILTER = 'crop=40:24:1222:40,format=gray,scale=200:-1,negate';
export const KILLS_TESS_ARGS = ['-c', 'tessedit_char_whitelist=0123456789'];

/**
 * Kill events from the counter. Reads are noisy (4 and 7 swap, the counter hides behind scopes and menus),
 * so a new count is accepted only when it is 1 to 3 above the current one and read `confirmReads` more times within `confirmSec`. Each step becomes one kill event per kill,
 * at the first read of the new count. The counter resets every match.
 */
export function killEvents(reads: OcrRead[], segments: Segment[], confirmSec = 14, confirmReads = 2): WzEvent[] {
  const out: WzEvent[] = [];
  for (const seg of segments) {
    const inSeg = reads
      .filter((r) => r.t >= seg.start && r.t <= seg.end)
      .map((r) => ({ t: r.t, v: /^\d{1,2}$/.test(r.text.replace(/\s/g, '')) ? Number(r.text.replace(/\s/g, '')) : NaN }))
      .filter((r) => !Number.isNaN(r.v));
    let cur = 0;
    // The stream can join a match in progress. A count already showing in the first seconds is the starting point, not kills.
    const lead = inSeg.filter((r) => r.t - seg.start <= BASELINE_SEC);
    if (lead.length && lead[0]!.v > 0) {
      const counts = new Map<number, number>();
      for (const r of lead) if (r.v > 0) counts.set(r.v, (counts.get(r.v) ?? 0) + 1);
      const best = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
      // A count never goes down. If the next minutes keep showing a lower one, the first reads were a menu or the map.
      const later = inSeg.filter((r) => r.t - seg.start > BASELINE_SEC && r.t - seg.start <= BASELINE_CHECK_SEC);
      const lower = later.filter((r) => best && r.v < best[0]).length;
      if (best && best[1] > confirmReads - 1 && lower < BASELINE_LOWER_READS) cur = best[0];
    }
    out.push(...killSteps(inSeg, cur, seg.start, confirmSec, confirmReads));
  }
  return out;
}

/** Steps of the counter up from `cur`, one event per kill. `reads` start after the moment `cur` was right (`since`). */
export function killSteps(reads: { t: number; v: number }[], cur: number, since: number, confirmSec = 14, confirmReads = 2, maxStep = 3): WzEvent[] {
  const out: WzEvent[] = [];
  for (let i = 0; i < reads.length; i++) {
    const r = reads[i]!;
    // Tesseract drops the thin 1 of a two-digit count, so "2" after 9 kills may be 12.
    const cands = cur >= 9 && r.v < 10 ? [r.v, r.v + 10] : [r.v];
    const c = cands.find((v) => v > cur && v <= cur + maxStep);
    if (c === undefined) continue;
    const same = (v: number) => v === c || (c >= 10 && v === c - 10);
    const seen = reads.slice(i + 1).filter((o) => o.t - r.t <= confirmSec && same(o.v)).length;
    if (seen < confirmReads) continue;
    // The kill happened after the last read at the old count and before this one.
    let from = since;
    for (let j = i - 1; j >= 0; j--) {
      const v = reads[j]!.v;
      if (v === cur || (cur >= 10 && v === cur - 10)) {
        from = reads[j]!.t;
        break;
      }
    }
    const exact = c - cur === 1 && r.t - from <= EXACT_GAP_SEC;
    for (let k = cur + 1; k <= c; k++) out.push({ t: r.t, kind: 'kill', detail: `#${k}`, weight: EVENT_WEIGHT.kill, from, exact });
    cur = c;
  }
  return out;
}

/** True when the banner strip is teal (our VICTORY) and not orange or red (ENEMY VICTORY). Averages the left quarter of the banner. */
async function isTeal(src: string, t: number, workDir: string): Promise<boolean> {
  const { run } = await import('./exec.ts');
  const { readFile } = await import('node:fs/promises');
  const out = `${workDir}/tone.ppm`;
  try {
    await run('ffmpeg', ['-v', 'error', '-y', '-ss', String(t), '-i', src, '-frames:v', '1', '-vf', 'crop=in_w*0.25:in_h*0.102:0:in_h*0.87,scale=1:1:flags=area', '-c:v', 'ppm', out]);
    const b = await readFile(out);
    const r = b[b.length - 3]!;
    const bl = b[b.length - 1]!;
    return bl >= r;
  } catch {
    return false;
  }
}

/**
 * The VICTORY banner (bottom left of the match summary) is too stylised for the stacked keyframe OCR,
 * but reads fine from a plain full-resolution crop. Samples a few frames around a match end and
 * returns the label placement ("win", "2nd place") or undefined when nothing was read.
 */
export async function readEndBanner(
  src: string,
  endT: number,
  workDir: string,
  win: { back: number; step: number; count: number } = { back: 20, step: 2.5, count: 14 },
): Promise<number | undefined> {
  const { mkdir } = await import('node:fs/promises');
  const { run } = await import('./exec.ts');
  await mkdir(workDir, { recursive: true });
  const banner: string[] = [];
  const aar: string[] = [];
  for (let k = 0; k < win.count; k++) {
    const t = Math.max(0, endT - win.back + k * win.step);
    const read = async (name: string, crop: string, into: string[]) => {
      const png = `${workDir}/${name}-${k}.png`;
      try {
        await run('ffmpeg', ['-v', 'error', '-y', '-ss', String(t), '-i', src, '-frames:v', '1', '-vf', crop, png]);
        const r = await run('tesseract', [png, '-', '--psm', '11']);
        into.push(r.stdout);
      } catch {
        /* a missed frame is fine */
      }
    };
    // MATCH SUMMARY: banner bottom left. A bare VICTORY gets a full width read (ENEMY sits bottom right) and a colour check. AFTER ACTION REPORT: PLACED nTH top left.
    await read('banner', 'crop=in_w*0.47:in_h*0.102:0:in_h*0.87', banner);
    // A plain VICTORY only counts for us when it is teal. The enemy squad's VICTORY is orange and OCR often drops the ENEMY next to it.
    const last = banner[banner.length - 1];
    if (last && /VICTORY/i.test(last) && !/ENEMY/i.test(last)) {
      const wide: string[] = [];
      await read('wide', 'crop=in_w:in_h*0.102:0:in_h*0.87', wide);
      if (/ENEMY/i.test(wide[0] ?? '') || !(await isTeal(src, t, workDir))) banner[banner.length - 1] = 'ENEMY VICTORY';
    }
    await read('aar', 'crop=in_w*0.4:in_h*0.14:0:in_h*0.17', aar);
  }
  return placementOf(banner) ?? placementFromAar(aar);
}
