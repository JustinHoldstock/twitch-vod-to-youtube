# twitch-vod-to-youtube

Turns Twitch stream VODs into YouTube content:

1. Matches or rounds cut into their own videos
2. Shorts (9:16, 60 seconds or less), 1 to 5 per match, only where the payoff is on screen
3. An optional highlight reel (built, off by default)

New here? Read `START-HERE.md`.

## How it runs

Claude runs this from the Claude desktop app with this folder connected. Code here does the mechanical work. Claude does the judgment work and the YouTube steps. `CLAUDE.md` is the runbook Claude follows.

```
discover -> fetch -> segment -> score -> render -> review -> upload (private) -> publish (on the creator's word) -> clean
```

| Stage | Who | Notes |
| --- | --- | --- |
| discover | code: lists new Twitch past broadcasts with yt-dlp | |
| fetch | code: downloads the VOD, resumable | |
| segment | code: OCR on keyframes finds match boundaries | Gears Horde Siege and Warzone built in; other games use generic mode |
| score | code: finds highlight candidates | Gears ribbons, Warzone kill feed, audio loudness; generic mode is loudness only |
| render | code: ffmpeg cuts for matches, reel and Shorts, resumable | |
| picks and copy | highlight-reviewer and copywriter agents | creator edits final copy |
| upload | studio-uploader agent in YouTube Studio | always Private |
| publish | studio-uploader agent, or `yt-publish` with the YouTube API | only videos the creator names in chat |
| clean | `clean` deletes a session's video files and yt-dlp fragments once all public | |

Each session lives in `data/sessions/<vodId>/` with a `manifest.json` that tracks every stage and output.

## Commands

```
./install.sh                          # once, through Claude's shell
npm run gnp -- status
npm run gnp -- discover
timeout 170 npm run gnp -- run <vodId>
npm run gnp -- candidates <vodId>
npm run gnp -- pick <vodId> <idx>[:start-end] ...
timeout 170 npm run gnp -- render <vodId>
npm run gnp -- copy <vodId>
npm run gnp -- sheet <vodId> <startSec> <endSec> [count]
npm run gnp -- upload-folder <vodId>
npm run gnp -- mark <vodId> <outputId|matches|shorts|all> youtube=<id> review=<status>
npm run gnp -- clean <vodId>
npm run gnp -- yt-auth | yt-channel | yt-sync <vodId> | yt-publish <vodId> <id> ... | yt-upload <vodId>   # optional YouTube API, see docs/youtube-api.md
npm run typecheck
```

## Constraints that shape the design

- **3 minute shell cap.** Each command Claude runs is cut off at about 3 minutes, and background processes do not survive between commands. Every stage is safe to call again and picks up where it stopped. fetch resumes through yt-dlp's part file. render skips finished files and writes through temp names.
- **Twitch VOD retention.** Past broadcasts are kept 7 days for non-Affiliate channels (14 for Affiliates). "Store past broadcasts" must be on.
- **YouTube API private lock.** Uploads from unaudited API projects are locked private, so uploads go through YouTube Studio in the browser. The optional API client (`docs/youtube-api.md`) records ids, checks fields and publishes today, and takes over uploads once the project passes YouTube's audit.

Needs Node 22+, Python 3, ffmpeg and tesseract in the shell Claude uses. Built and tested in the Claude desktop app's Linux shell on a Mac host. Other hosts are untested: setup runs `scripts/check-env.sh` first and adapts. See `START-HERE.md`, "Platform support".

## License

MIT. See `LICENSE`.
