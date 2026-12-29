---
name: game-night-setup
description: One time onboarding for the game night pipeline. Use when config/creator-profile.md is missing or empty, when the creator says set me up, or on first open of this folder. Interviews the creator and fills in their profile and config.
---

# Game night setup

Goal: turn this blank kit into one creator's working pipeline. The creator answers questions. You fill in `config/creator-profile.md` and `config/pipeline.json`. Do not draft from assumptions: ask first, in small batches (AskUserQuestion when you have it, plain text otherwise), and write only what they said.

## 1. Compatibility check

This kit was built and tested in the Claude desktop app's Linux shell (`device_bash`) with the folder mounted, on a Mac host. Other hosts, Windows in particular, are untested. Do not assume. Check first and decide.

1. Find the folder with `ls $HOME/mnt`. If this repo is not connected, ask the creator to add it with "Add folder" in the Claude desktop app. If there is no `device_bash` or no shell in the connected folder at all, stop and tell the creator the pipeline cannot run here.
2. Run `./scripts/check-env.sh` and read it. Also ask the creator which computer they use (Mac, Windows, other) and what game, so you know the host.
3. Decide, and tell the creator in plain words what works, what does not and what you will change:
   - `shell_os` is Linux and every tool is `ok`: continue.
   - A tool is MISSING: try to install it in the shell. If you cannot, say which and stop.
   - `symlinks: FAIL`: nothing to change. `upload-folder` copies files instead, which uses more disk space. Say so.
   - `delete: BLOCKED`: ask for delete permission on this folder before the first `clean`, not now.
   - `folder_writable: FAIL`: stop. The pipeline writes video and manifests into the folder.
   - Windows host: mention the sleep setting (CLAUDE.md, step 8) and that the file picker in Studio takes a pasted Windows path. Ask the creator for the Windows path of the folder so you can give it to them at upload time.
   - Anything else that looks wrong: say what you saw. Do not paper over it, and do not rewrite stages to work around it.
4. Record the host (OS, and any workaround) in the profile under "Stream setup" so later runs know.

## 2. Install

1. Run `./install.sh` through device_bash. It runs the check again. If it names missing tools, try to install them in the shell, and tell the creator what you could not fix.
2. If `config/creator-profile.md` or `config/pipeline.json` do not exist, the script made them from the examples.

## 3. Interview

Work through `config/creator-profile.md` section by section. Ask a section at a time, not everything at once. Rules:

- Never invent a value. An empty line stays empty if the creator says it does not apply.
- Identity: Twitch channel (also goes in `config/pipeline.json` as `twitchChannel`), YouTube channel name exactly as Studio shows it (also goes in `config/pipeline.json` as `youtube.channelTitle`), which handle may appear in public copy. Offer the optional YouTube API setup in `docs/youtube-api.md` after the rest is done.
- Stream setup: what is in the footage. If the creator speaks or has people on voice, record exactly who may be heard. Anyone else heard in a VOD stops the run (CLAUDE.md).
- What to publish: matches or rounds as their own videos, Shorts per match (`shorts.perMatch`), reel length (`highlights.targetSeconds`, 0 is off), full night upload yes or no.
- Games: for each game, the words in their Twitch title that identify it. Add each to `games` in `config/pipeline.json` as `"<id>": { "titleMatch": [...] }`. Gears E-Day (`gears-e-day`) and Warzone (`warzone`) have built-in detectors. Any other game uses the generic detector; say so and point at `docs/add-your-game.md`. Remove the built-in game entries they do not play.
- Voice: ask for two or three real titles and descriptions they like or have used, and any words or punctuation they never want. Write the title and description formats from those, in their words. Read your draft formats back and get a yes.
- Highlight taste: per game, what makes a good Short and what to skip.
- Working style: whether to ask before building anything new, and how long replies should be.

## 4. Check

1. Read both files back and list any line still empty that a run needs (creator name, Twitch channel, YouTube channel name, at least one game, title formats).
2. `npm run gnp -- discover` then `npm run gnp -- status`. If discover finds nothing, check that the channel name is right and "Store past broadcasts" is on in the Twitch Creator Dashboard.
3. Tell the creator in a few lines what is set up and what is missing. Next step is the `game-night-run` skill after their next stream.

Do not touch the hard rules in `CLAUDE.md`. If the creator wants one changed, show them the line and let them edit it.
