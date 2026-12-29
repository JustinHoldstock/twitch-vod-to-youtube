# Roadmap

Built:

- discover, fetch (resumable), segment, score, render (resumable)
- Gears Horde Siege and Warzone detectors; generic mode for any other game
- Contact sheets for picking Shorts and finding boundaries (`candidates`, `sheet`)
- Warzone kill cards and medals, result banner and squads left, so kills, streaks and placements come out without looking by hand
- Batches that fit the limits: render stops before the shell cap, uploads go in folders of 15
- `npm test` with real OCR reads
- Copy drafts (built-in games) and copywriter agent
- YouTube Studio upload as Private and publish on the creator's word, through the browser
- Clean up of finished sessions
- YouTube Data API client: device flow auth, id sync and field checks after Studio uploads, publish by id, resumable uploads (off until the API project passes YouTube's compliance audit)

Ideas, not built:

- Review queue: a Claude artifact with a database, one row per output, preview, title, approve or reject
- Scheduled run: a daily task that runs `discover` and only works when a new VOD exists
- Thumbnail agent: cover art for each upload
- Chat activity and viewer clips as highlight signals
- Switch uploads to the API after passing YouTube's compliance audit
- More game detectors (see `add-your-game.md`)
