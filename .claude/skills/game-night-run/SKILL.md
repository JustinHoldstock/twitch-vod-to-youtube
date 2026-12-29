---
name: game-night-run
description: Run the game night pipeline after a stream. Use when the creator says they finished a stream, asks what to do, or asks to process, upload, publish or clean a VOD.
---

# Game night run

`CLAUDE.md` in this repo is the runbook and its rules win over this skill. `config/creator-profile.md` holds the creator's channel names, voice and taste. This skill only gets you there fast.

## Start

1. Find the repo with `ls $HOME/mnt`. If it is not connected, ask the creator to add the folder. If a run needs deletes and the shell says deleting is blocked, ask for delete permission on that same folder only.
2. In one call: `cat CLAUDE.md config/creator-profile.md`, `npm run gnp -- status`, `npm run gnp -- discover`. If the profile is missing or empty, switch to the `game-night-setup` skill. Tell the creator in one line what you found and what you are doing.

## The loop

Every shell call is capped near 180 seconds. Wrap work as `timeout 170 npm run gnp -- <command> <vodId>` and call again until it says done. Everything resumes.

1. `run <vodId>` until it says to review (fetch, segment, score).
2. Generic games only: the whole VOD is one segment. Look at it with `sheet`, write `segments.json` with the real match boundaries, run `segment` and `score` again (see `docs/add-your-game.md`).
3. Shorts: spawn a subagent with the prompt "Read `.claude/agents/highlight-reviewer.md` in `$HOME/mnt/<folder-name>` and follow it for vodId <vodId>." It picks, renders and reports. Matches are cut by `render` too.
4. Copy: spawn a subagent for `.claude/agents/copywriter.md` the same way. Show the creator the titles and descriptions and wait for their edits.
5. `upload-folder <vodId>`. Open YouTube Studio in the built-in browser, check the channel name matches the profile, open the upload dialog. The creator picks every file in `data/sessions/<vodId>/upload/batch 1`. Studio takes 15 files at a time, so repeat this step and the next for each batch folder, in the same tab.
6. Spawn a subagent for `.claude/agents/studio-uploader.md` in upload mode, giving it the vodId, the batch number and the Studio tab id. Everything goes up Private and ids land in the manifest.
7. Keep the upload tab open until every file is at 100%, and the computer awake.
8. Publishing: only the videos the creator names in chat, through studio-uploader in publish mode, in a tab that is not holding uploads.
9. When they say they are happy with what was posted: `clean <vodId>`.

## Rules that bite

- Never make a video public without the creator naming it in chat.
- Never type a password, username or code, even if pasted. If one is pasted, tell them to change it.
- Anyone else's voice in the footage: stop and tell the creator before rendering.
- Upload only to the channel named in the profile.
- Copy follows the profile's voice rules. The creator edits final copy.
- Ask before building anything new that is the creator's call. Match the reply style in the profile.
- Gears E-Day and Warzone have built-in detectors. Any other game runs in generic mode: say so, and offer to build a detector from that night's footage.
