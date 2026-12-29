# Reference: the two built-in detectors

Both were tuned on a handful of real VODs at 720p and 1080p (frames are scaled to 1280x720 first). Treat them as worked examples. HUD changes, game updates and different video quality can break the markers.

## Gears of War: E-Day, Horde Siege (`src/lib/gears.ts`, `src/lib/gears-ribbons.ts`)

- **Start:** the "mission is about to start" banner. A long stretch of gameplay with no banner counts as a fallback start.
- **End:** the Mission Results screen, or the squad lobby if the squad left early. Settings, MVP and victory screens inside a mission are ignored.
- **Label:** `Horde Siege: <mission name>` read from the results screen.
- **Highlights:** ribbons in the bottom right are OCR'd at every keyframe and weighted toward kills, streaks and executions, plus game audio loudness. A red cog in the middle of the screen means the player went down, which is not a highlight.

## Call of Duty: Warzone (`src/lib/warzone.ts`, `src/lib/warzone-cards.ts`, `scripts/python/kill_cards.py`)

- **Start:** the plane (CHOOSE A LANDING ZONE, ENTERING THE WARZONE), so the warm up lobby is left out.
- **End:** the placement screen, the match summary (found by its dated header), or the lobby and loadout menus.
- **Placement:** the big result banner is read on its own around every match end. ENEMY VICTORY counts as 2nd place only when the squads left counter showed 2 right up to it. `resultAt` on the segment says when the banner came up.
- **Highlights:** kill cards ("5TH KILL") and medals ("TRIPLE KILL") bottom center, the kill counter in the top right for kills between cards, the player's own popups (ENEMY DOWNED, SQUAD WIPED, ELIMINATION, HEADSHOT, vehicle kills), audio spikes next to kills marked as explosions, and a run up candidate before a win or 2nd place.
- **Known gaps:** helicopter and vehicle kill text was not confirmed on real footage, so that pattern is a guess. Popup OCR is weaker over snow.

## Shared pieces

- `src/lib/keyframe-ocr.ts`: resumable OCR of one screen region at every keyframe inside time ranges.
- `src/stages/score.ts`: `loudnessTrack` (RMS level every half second, cached) and `loudnessScorer`.
- `src/stages/review.ts`: `candidates` (contact sheet), `pick`, `copy`, `sheet`, `upload-folder`, `mark`.
