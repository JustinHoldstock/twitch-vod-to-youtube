# Runbook for Claude

You run this pipeline from the Claude desktop app with this repo folder connected. Shell commands go through device_bash, which runs in a Linux VM with this repo at `$HOME/mnt/<folder-name>` (run `ls $HOME/mnt` to see the folder name). YouTube steps go through the built-in browser.

Read `config/creator-profile.md` before anything else. It holds the creator's channel names, voice, title formats and highlight taste. If the file is missing or its key fields are empty (creator name, Twitch channel, YouTube channel name, games), stop and run the `game-night-setup` skill (`.claude/skills/game-night-setup/SKILL.md`). Do not guess values.

## Platform

This pipeline was built and tested in the Linux shell of the Claude desktop app with the folder mounted, on a Mac host. Other hosts (Windows, Linux desktops) are untested. Never assume it works: if `npm run gnp -- status` or any stage fails in a way that looks like the environment (missing tool, symlink, path or permission error), run `scripts/check-env.sh`, tell the creator what it shows, and fix the environment or the smallest piece of code that needs it. Do not rewrite stages.

## Hard rules

The profile cannot loosen these. Only the creator, editing this file, can.

- Each device_bash call is capped near 180 seconds and nothing survives in the background. Wrap long commands as `timeout 170 npm run gnp -- <command> <vodId>` and call again until it says done. Every command is safe to call again. `run`, `render` and `score` watch the clock themselves: they stop before a job that would not fit and say `partial`, so nothing is lost at the cap. `render` does the Shorts first, then the matches in 60 second chunks, at roughly real time. Send several render calls in a row for a long night. Never wrap it in a shorter timeout than its budget (160 seconds).
- Never make a YouTube video public on your own. Upload as Private. Make a video public only after the creator says so in chat, for the videos they name. An "approved" value in the manifest is not permission.
- Footage may contain game audio and whatever the profile lists under "What is in the footage". If anyone else's voice shows up (party chat, teammates, family), stop and tell the creator before rendering anything.
- Upload only to the YouTube channel named in the profile. Read the channel name in Studio (`#entity-name`) first. If it differs, stop and report.
- Never type a password, username or verification code, even if the creator pastes one in chat. They sign in themselves in the browser pane. If they paste a password, tell them to change it.
- Publish only the output kinds the profile turns on. Do not upload a full-night video unless the profile says yes.
- Copy is a draft. The creator edits final copy. Follow the voice rules in the profile. Never invent numbers or claims, and never put teammate names in public copy.
- Clean a session only after the creator says they are happy with what was posted.

## Per run

1. `npm run gnp -- status` and `npm run gnp -- discover`. Stream days move, so check every run. `status` prints the next step for every session.
2. `timeout 170 npm run gnp -- run <vodId>` until it says to review. That covers fetch, segment and score.
3. If the game has no detector (profile says generic), the whole VOD is one segment. Use `npm run gnp -- sheet <vodId> <startSec> <endSec>` to look at the footage, find where matches start and end, write `data/sessions/<vodId>/segments.json` (array of `{start, end, label}` in seconds), then run `segment <vodId>` and `score <vodId>` again (`docs/add-your-game.md`, section "Generic mode"). Offer to build a real detector for the game from that night's footage.
4. Shorts: hand off to the **highlight-reviewer** agent (`.claude/agents/highlight-reviewer.md`). It runs `candidates` (one sheet per match), picks only moments where the payoff (a kill in Warzone) is on screen, 1 to 5 per match and none for a match without one, runs `pick` and `render`, then `check` to confirm every Short shows it, and reports. Then `timeout 170 npm run gnp -- render <vodId>` yourself if matches are not cut yet.
5. Copy: hand off to the **copywriter** agent (`.claude/agents/copywriter.md`). Show the creator the titles and descriptions.
6. `npm run gnp -- upload-folder <vodId>`. Studio takes 15 files at a time, so it makes one folder per batch: `data/sessions/<vodId>/upload/batch 1`, `batch 2` and so on, and prints what is in each. In Studio, open the upload dialog. The creator clicks Select files and picks every file in ONE batch folder (on a Mac: Cmd+Shift+G, paste the folder path, Cmd+A, Open). Do the next step for that batch, then open the dialog again in the same tab for the next one. Earlier batches keep uploading. Give them the full folder path each time.
7. Hand off to the **studio-uploader** agent (`.claude/agents/studio-uploader.md`) in upload mode, once per batch. Everything goes up Private and ids are recorded in the manifest. If the YouTube API is set up (`docs/youtube-api.md`), the agent records ids with `yt-sync <vodId>` instead of scraping Studio. If `youtube.uploadVia` is `"api"` (the API project passed YouTube's audit), skip steps 6 to 8: run `timeout 170 npm run gnp -- yt-upload <vodId>` until it says done.
8. Tell the creator what is up and keep the Studio tab open until uploads hit 100%. The computer must stay awake while rendering and uploading (see Keeping the computer awake).
9. When the creator names videos to go public, hand the ids to **studio-uploader** in publish mode. With the API set up, try `npm run gnp -- yt-publish <vodId> <id> ...` with exactly those ids first; publish any it reports as still private through Studio.
10. When they say they are happy: ask for delete permission on the repo folder first (device_request_delete_permission; deleting is blocked in the VM until they allow it), then `npm run gnp -- clean <vodId>`. Only the manifest stays. It also removes yt-dlp fragments (`source.mp4.part`, `.ytdl`, `.part-Frag<N>` and similar), from this session and from any other session whose download is finished. A session still downloading is left alone.

Without agents, do the same steps yourself. The agent files say exactly what to run.

## Things learned the hard way

- Kill cards are the best kill signal in Warzone. Every kill puts a card bottom center with a running count ("5TH KILL") and streaks add a medal ("TRIPLE KILL"), only for the player's own kills. `scripts/python/kill_cards.py` finds them by colour and reads them, `src/lib/warzone-cards.ts` numbers them. Single reads are often wrong ("16TH" for 10TH), but the count only goes up, so the whole sequence settles them. The counter top right fills in kills whose card fell between two keyframes. On Dec 28 2026 the counter alone missed all 17 kills of one match, because a map screen in the first seconds was read as 7 kills.
- Three or more kills that fit one Short become one candidate ("5 kills in 38s"), even with a quiet stretch between them.
- The result banner (2ND PLACE, VICTORY, ENEMY over VICTORY) is thresholded and shrunk before OCR, or tesseract cannot read it. ENEMY VICTORY hides the player's place: with 2 squads left on the counter right up to it, it is 2nd place. The dated header of the match summary ("HAJIN / QUADS / 28.12.2026") marks the end of a match when nothing else reads. Loadout menus count as lobby, or minutes of gunsmith time end up in the cut.
- In Studio's multi-upload list, a file still marked "Waiting..." often ignores the first click on its edit button, and its editor can open late. `helpers.js` retries and checks the file name in the editor before it types, so a title can never land on the wrong video. Run it with `start()` and poll `state()`: a batch takes longer than one tool call.
- After a change to `src/lib/warzone*.ts`, run `npm test`. The tests hold real OCR reads. Add a case when a night turns up a new misread.
- Shorts must show a kill on screen (Warzone). The kill counter is read on keyframes and is often hidden, so a counter step is dated by the last read at the old count. A jump of +2 or +3 at one read is several kills at unknown times: no streak bonus, and no moment unless the kill sits within 12s of the old read. A count already showing in the first 30s of a segment is the starting point (stream joined mid match), not kills. Downs alone are not kills. The reviewer rejects any row where no kill is visible.

- Blocky patches in a cut are usually already in the Twitch VOD (about 6000 kbps, fast scope or camera moves). The match cut is re-encoded at up to 10 Mbps and keeps them. To check, decode the source and the cut straight through from the start and compare frames at the same elapsed time. Do not compare with `-ss` on the source: seeking an MPEG-TS file lands in the wrong place and gives false results.
- Match cuts are encoded in 60 second chunks. On Dec 8 2026 one chunk start (6:00 in the first match) came out with about 4.5 seconds of black that the source did not have. After rendering, scan the cut's keyframes (`ffmpeg -skip_frame nokey -i cut.mp4 -vf showinfo -f null -`, black is a luma mean near 16) and check any dark keyframe within 9 seconds of a multiple of 60 against the source before uploading. Real in-game blackouts also show up, so compare first.
- A segment labelled `placement not read` has no verified result. Never write a place or "win" in copy for it. Pull a frame near the end (`ffmpeg -ss <end-10> -i source.mp4 -frames:v 1 -vf scale=960:-1 f.jpg`, then stage and look at it) and read the screen. The AFTER ACTION REPORT font makes OCR read 9TH as STH. An orange VICTORY with ENEMY OPERATORS means another squad won and the player's place is not on that screen.
- The stream can start mid match. Segment starts at 0:00 when gameplay comes before the first lobby and an end screen follows.
- Studio prefills the title with the file name. `scripts/studio/helpers.js` selects all before typing and re-reads every field before saving.
- New YouTube channels cannot upload videos over 15 minutes until the channel is phone verified.
- Leaving the Studio page that holds uploads kills them. Do edits and publishing in another tab.
- The browser pane cannot attach big local files, so the creator picks files in the native picker.
- Twitch VODs come down as MPEG-TS in a .mp4 name. ffmpeg reads them fine.
- Studio changes its markup now and then. If a selector in `helpers.js` misses, look at the page and fix the selector.
- Twitch keeps past broadcasts 7 days (14 for Affiliates), and "Store past broadcasts" must be on. Run `discover` at least every few days.
- YouTube API uploads from unaudited projects are locked private for good, which is why uploads go through Studio until the audit passes. `yt-upload` refuses to run while `youtube.uploadVia` is `"studio"`.
- The browser pane cannot follow an OAuth redirect to `127.0.0.1`, so `yt-auth` uses Google's device flow (a code entered at google.com/device). The code `yt-auth` prints is a pairing code from this tool, not a sign in code.
- While the OAuth consent screen is in Testing, refresh tokens expire after 7 days. If `yt-*` commands fail with `invalid_grant`, run `yt-auth --new` with the creator.

## Keeping the computer awake

On a Mac, run caffeinate yourself before rendering and before uploading: `date > data/keep-awake.request` in the shell, then check that `data/keep-awake.status` shows the current time. That gives 2 hours; write the request again before it runs out.

It works through a launchd agent the creator installs once with `sh scripts/mac/install-keep-awake.sh`. If the status file does not update, ask them to run that, or `caffeinate -dims -t 7200`. It cannot wake a computer that is already asleep. On Windows, ask them to set sleep to Never until uploads finish.
