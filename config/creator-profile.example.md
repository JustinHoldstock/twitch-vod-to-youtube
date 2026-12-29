# Creator profile

Filled in during setup by the creator and their Claude. Every agent reads this file at the start of a run. Safety rules are not here. They live in CLAUDE.md and this file cannot loosen them.

Leave a line empty if it does not apply. Do not guess a value; ask.

## Identity
- Creator name (what Claude calls you in chat):
- Twitch channel (must match twitchChannel in config/pipeline.json):
- YouTube channel name, exactly as YouTube Studio shows it:
- Handle allowed in public copy (channel handle or gamertag, or none):
- Links for the end of every description (one per line, or none):

## Stream setup
- Platform you play on:
- Computer you run Claude on (Mac, Windows, other), and any workarounds setup recorded:
- What is in the footage: game audio only, or your own voice, or other:
- Who else might be heard (teammates, party chat, family):
- Usual stream days and times (they may move):
- Twitch Affiliate (VODs kept 14 days) or not (7 days):

## What to publish
- Cut each match, round or session into its own video (yes or no):
- Most Shorts per match (1 to 5, only moments with a clear payoff on screen, fewer is fine):
- Highlight reel length in seconds (0 means off):
- Upload the full night as one video (yes or no):
- Audience setting: Not made for kids (fixed in scripts/studio/helpers.js, changing it needs a code edit)

## Games
One block per game. Copy the block for each extra game.

- Game name:
- Words in your Twitch title that identify it (these go in config/pipeline.json under games):
- Detector: gears-e-day, warzone, or generic (generic means loudness only plus hand set match boundaries; see docs/add-your-game.md)
- What counts as one match or round in this game:
- How a match ends (screen or event the footage shows):

## Voice for titles and descriptions
- Voice (for example plain and direct, dry, hype):
- Punctuation and words to avoid (for example em dashes, en dashes, hype words):
- Facts allowed in copy: only what the footage or on screen text shows. Never invent numbers, scores or claims.
- Names allowed in copy (yours only, never teammates, unless you list them here):
- Title format for match videos:
- Title format for Shorts:
- Description format:
- Hashtags, per game and for Shorts:
- Final say: the creator edits all copy. Agents draft and never treat a draft as final.

## Highlight taste
What makes a good Short for you in each game, and what to skip.

## Working style
- Ask before building something new that is your call (yes or no):
- Reply style (for example short and action first):
