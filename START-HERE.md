# Start here

This is a pipeline that turns your Twitch streams into YouTube videos: each match or round cut into its own video, plus vertical Shorts. Claude runs it from the Claude desktop app. Code does the cutting. Claude does the judgment calls (picking highlights, drafting titles) and the YouTube Studio steps. Nothing goes public until you name the videos in chat.

## What you need

- The Claude desktop app, signed in
- A Twitch channel with "Store past broadcasts" turned on (Creator Dashboard, Settings, Stream)
- A YouTube channel, phone verified so it can upload videos over 15 minutes
- This folder on your computer

## Platform support

Everything runs in the Linux shell that the Claude desktop app gives Claude (`device_bash`), with your folder mounted into it. This kit was built and tested only against that setup, on a Mac host. Windows and other hosts are untested.

So setup begins with a compatibility check (`scripts/check-env.sh`). Claude must read the result and tell you plainly what works and what does not before it goes on. If the check fails, Claude says what it found and adapts only what it has to (see the setup skill, step 1). If the desktop app cannot give Claude a shell in the connected folder at all, the pipeline cannot run, and Claude will say so instead of working around it.

Host specific things to expect on Windows: set the PC to never sleep while uploading, and paste the folder path into the file picker's address bar when you select files in YouTube Studio.

## Setup (about 15 minutes)

1. Get this folder on your computer: `git clone` the repo, or use Code, Download ZIP on GitHub and unzip it somewhere you keep projects.
2. In the Claude desktop app, start a chat and use "Add folder" to connect this folder.
3. Say: **Read START-HERE.md and set me up.**
4. Answer Claude's questions. It installs the tools and fills in your profile (`config/creator-profile.md`) and config (`config/pipeline.json`). It asks one section at a time and writes only what you tell it.

## After your next stream

Open a chat with this folder connected and say: **I just finished streaming. Run the pipeline.**

Claude finds the VOD, cuts matches, picks Shorts, drafts titles, and walks you through the YouTube upload. You pick the files in the native file picker, one folder of 15 at a time, because the browser pane cannot attach large local files. Everything uploads Private. You tell Claude which videos to publish.

## Things to know

- Gears of War: E-Day (Horde Siege) and Call of Duty: Warzone have built-in detectors that find matches and highlights. Any other game runs in generic mode: the pipeline still works, but match boundaries are set by Claude looking at your footage and highlights come from loud stretches only. `docs/add-your-game.md` explains how to have Claude build a real detector for your game.
- Your profile, config and downloaded footage stay on your computer. Nothing in this kit contains anyone's accounts. You sign in to YouTube yourself in the browser pane. Claude never types a password, username or code.
- Claude never publishes on its own, never uploads to a channel other than the one in your profile, and stops if anyone's voice other than what you listed is in the footage.
- Run `npm run gnp -- status` (or ask Claude) any time to see where each stream stands.

## For Claude, when asked to set this up

Run the `game-night-setup` skill: `.claude/skills/game-night-setup/SKILL.md`. Read `CLAUDE.md` first. Its hard rules win over everything else.

## What is in this folder

| Path | What it is |
| --- | --- |
| `CLAUDE.md` | The runbook and hard rules Claude follows |
| `config/creator-profile.example.md` | Your channel names, voice, formats and taste (copied to `creator-profile.md` on install) |
| `config/pipeline.example.json` | Twitch channel, games, Shorts settings (copied to `pipeline.json` on install) |
| `.claude/agents/` | Three agents: highlight-reviewer, copywriter, studio-uploader |
| `.claude/skills/` | Two skills: game-night-setup, game-night-run |
| `src/` | The pipeline code (TypeScript) |
| `scripts/check-env.sh` | Compatibility check run first during setup |
| `scripts/studio/helpers.js` | The YouTube Studio automation helpers |
| `docs/` | How to add your game, how the built-in detectors work, optional YouTube API setup, roadmap |
| `PRIVACY.md` | Privacy policy for the YouTube API client, usable as the consent screen's privacy link |
