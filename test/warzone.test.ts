import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Segment } from '../src/types.ts';
import { killTimeline, medalEvents, numberCards } from '../src/lib/warzone-cards.ts';
import { classifyWz, killEvents, resultFromBanner, secondBySquadsLeft, warzoneHighlights } from '../src/lib/warzone.ts';

// The OCR texts below are real reads from a 1080p Warzone night, mistakes included.
const seg = (start: number, end: number, extra: Partial<Segment> = {}): Segment => ({ index: 0, game: 'warzone', kind: 'match', start, end, ...extra });
const reads = (...r: [number, string][]) => r.map(([t, text]) => ({ t, text }));
const quiet = { loudness: () => 0, spike: () => false };

test('the dated match summary ends a match when the result itself did not read', () => {
  assert.equal(classifyWz('Sig OASUAL BATTLE ROYALE aan / quabs / 20.12.2026 ret a) wile'), 'end');
});

test('loadout menus between matches are lobby, play is not', () => {
  assert.equal(classifyWz('39 /68 WEAPON UNLOCKS NONE MUGI-X VIRO A muzzle breach'), 'lobby');
  assert.equal(classifyWz('KASTOV 762 96 150 ENEMY DOWNED'), 'play');
});

test('result banner', () => {
  const at = (...t: string[]) => resultFromBanner(t.map((text, i) => ({ t: 100 + 2 * i, text })), 110);
  assert.deepEqual(at('3RD PLACE', '38RD PLACE'), { t: 100, place: 3 });
  assert.equal(at('ATH PLACE')?.place, 4);
  assert.equal(at('27TH PLACE', '27TH PLACE')?.place, 27);
  assert.equal(at('VICTORY')?.place, 1);
  // Two lines on screen. Never a win.
  assert.deepEqual(at('ENEMY\nVICTORY', 'ENEMY\nVICTORY'), { t: 100 });
  assert.equal(at('Se =', ''), undefined);
});

test('second place behind ENEMY VICTORY needs the squads left counter', () => {
  assert.equal(secondBySquadsLeft(reads([82, '2'], [84, '2'], [86, ''], [88, '2'], [90, '1']), 92), true);
  assert.equal(secondBySquadsLeft(reads([82, '5'], [84, '5'], [86, '2']), 92), false);
});

test('misread kill cards are settled by the count going up', () => {
  const n = numberCards([
    { t: 10, reads: ['9TH KILL', '9TH KILL'] },
    { t: 24, reads: ['16TH KILL', '16TH KILL'] },
    { t: 42, reads: ['11TH KILL', 'TITH KILL'] },
  ]).map((c) => c.n);
  assert.deepEqual(n, [9, 10, 11]);
  assert.deepEqual(numberCards([{ t: 1, reads: ['4TH KILL'] }, { t: 3, reads: ['STH KIL2'] }]).map((c) => c.n), [4, 5]);
});

test('a wrong count in the first seconds does not swallow a match', () => {
  const lead: [number, string][] = [[8, '7'], [10, '7'], [12, '7']];
  const rest = Array.from({ length: 30 }, (_, i): [number, string] => [60 + 2 * i, i < 20 ? '1' : '2']);
  assert.deepEqual(killEvents(reads(...lead, ...rest), [seg(0, 200)]).map((e) => e.detail), ['#1', '#2']);
});

test('kills with a quiet stretch between them become one streak', () => {
  const cards = [
    { t: 138, reads: ['2ND KILL'] },
    { t: 238, reads: ['4TH KILL'] },
    { t: 240, reads: ['5TH KILL'] },
    { t: 244, medal: 'TRIPLE KILL' },
    { t: 276, reads: ['7TH KILL'] },
    { t: 280, medal: 'DOUBLE KILL' },
  ];
  const counter = reads([224, '2'], [230, '2'], [272, '5'], [274, '5']);
  const s = seg(0, 1243);
  const events = [...killTimeline(cards, counter, [s]), ...medalEvents(cards)].sort((a, b) => a.t - b.t);
  const best = warzoneHighlights(events, [s], quiet)[0]!;
  assert.match(best.reasons[0]!, /^5 kills in 38s$/);
  assert.ok(best.start < 236 && best.end > 280 && best.end - best.start <= 60);
});

test('the run-up to a win ends on the banner, not on the exfil scene', () => {
  const s = seg(0, 1300, { label: 'Casual Battle Royale: win', resultAt: 1230 });
  const h = warzoneHighlights([], [s], quiet)[0]!;
  assert.equal(h.end, 1236);
});
