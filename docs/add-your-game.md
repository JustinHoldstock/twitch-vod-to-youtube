# Add your game

Out of the box, two games have detectors: Gears of War: E-Day (Horde Siege) and Call of Duty: Warzone. Everything else runs in generic mode. This guide covers both generic mode and how to graduate a game to a real detector.

## How a game is chosen

`config/pipeline.json` has a `games` map. Each entry has `titleMatch`, a list of words. When a VOD is discovered, its Twitch title is checked against every entry, case insensitive. The first game with a word in the title wins. If nothing matches, the game is `unknown` and generic mode runs. So the creator needs to put the game name in their Twitch title (or edit the title in the session's `manifest.json` before segmenting).

## Generic mode

What it does:

- **segment**: reads `data/sessions/<vodId>/segments.json` if it exists. Format: `[{"start": 0, "end": 1260, "label": "Match 1"}, ...]`, times in seconds from the start of the VOD. If the file is missing, the whole VOD is one segment.
- **score**: slides a 45 second window (or the Shorts maximum, if shorter) across each segment, scores each by audio loudness against that segment's median, and keeps the top 12 that do not overlap.
- Everything after score (candidates, pick, render, copy, upload) works as for the built-in games. `copy` has no template for generic games, so the copywriter agent writes from the profile.

Workflow when Claude sees a generic game:

1. `timeout 170 npm run gnp -- run <vodId>` to download and process.
2. Find the boundaries by eye: `npm run gnp -- sheet <vodId> 0 <durationSec> 48` gives a contact sheet of 48 evenly spaced frames and prints each frame's time. Stage it and look. Zoom in with narrower ranges around any start or end.
3. Write `segments.json` with the real boundaries and labels.
4. `npm run gnp -- segment <vodId>` then `npm run gnp -- score <vodId>`. Both are safe to repeat.

## Building a real detector

A detector needs three things: a way to read the screen (OCR of fixed crops at every keyframe, since Twitch puts one keyframe about every 2 seconds), a rule that turns the text into game states, and a rule that pairs starts and ends into matches. Highlights need a signal on top (kill feed, medals, score popups, audio).

Ask Claude to do this from your footage. Give it one or two VODs of the game. A good session goes like this:

1. **Look.** Use `sheet` to find the screens that mark a match start (deploy screen, countdown, loading banner) and a match end (results, placement, victory or defeat banner). Look at the highlight moments too: where does the game show a kill, a medal, a streak?
2. **Pick crops.** For each marker, find the screen region where the text sits and write an ffmpeg filter that crops it, converts it to grayscale, inverts if needed and scales up. See `GEARS_OCR_FILTER` in `src/lib/gears.ts` and `WARZONE_OCR_FILTER` in `src/lib/warzone.ts` for the pattern. Test one frame by hand with `ffmpeg ... | tesseract`.
3. **Write the file** `src/lib/<game>.ts`: an OCR filter constant, `classify(text)` that returns a state by regular expression (match loosely, OCR garbles letters), and `find<Game>Matches(frames)` that pairs starts and ends and returns `Segment[]` with `game: '<game-id>'`. Copy the shape of `findGearsMatches` or `findWarzoneMatches`.
4. **Wire it in.**
   - `src/types.ts`: add the id to `GameId`.
   - `src/stages/segment.ts`: add a branch beside the Warzone one. `ocrKeyframes` in `src/lib/keyframe-ocr.ts` does the resumable extract and OCR for you.
   - `src/stages/score.ts`: add a branch beside the Warzone one, returning `Highlight[]` sorted best first. Reuse `loudnessTrack` and `loudnessScorer` for the audio signal, and add the game's on screen signals on top.
   - `config/pipeline.json`: add the game with its `titleMatch` words.
5. **Tune on the sample VOD**, then test on a second night. Expect two or three rounds.
6. **Copy template (optional).** Add a branch in `copy` in `src/stages/review.ts`, or just keep using the copywriter agent with title formats from the profile.
7. Run `npm run typecheck`.

Every stage must stay resumable: write output files through temp names, skip finished work, and check the time budget (`GNP_DEADLINE`) so a call returns `'partial'` before the shell cap.

See `docs/reference-games.md` for how the two built-in detectors work.
