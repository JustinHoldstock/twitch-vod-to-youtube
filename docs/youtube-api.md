# YouTube Data API

Optional. The pipeline works without it: uploads go through YouTube Studio in the browser pane. With API access, Claude can read the channel directly instead of scraping Studio, and once your API project passes YouTube's compliance audit, it can upload and publish without Studio at all.

## The catch: unaudited projects upload locked private

Every new Google Cloud project starts unaudited. Videos it uploads with `videos.insert` are restricted to private, and YouTube does not let you change them later or appeal. You have to upload them again through Studio or an audited project. So:

- Before the audit (`youtube.uploadVia: "studio"`): upload in Studio as always. The API handles the rest: `yt-sync` records the video ids and checks that title, description and the kids setting saved, and `yt-publish` can make named videos public.
- After the audit (`youtube.uploadVia: "api"`): `yt-upload` replaces the Studio upload. No file picker, no Studio tab to keep open.

`yt-upload` refuses to run while `uploadVia` is `"studio"`, so nobody burns a night of uploads by accident.

## What you need

- A Google account that owns the YouTube channel (the brand account or channel account you upload to)
- About 15 minutes in the Google Cloud console

No billing account and no free trial are needed. Skip the "Start free" banner.

## Setup

Do this signed in as the channel's Google account. Claude can click through it in the browser pane with you; you sign in yourself.

1. **Project.** Go to console.cloud.google.com/projectcreate, accept the terms, and create a project (any name, for example "Game Night Pipeline").
2. **API.** APIs and Services, Library, search "YouTube Data API v3", Enable.
3. **Consent screen.** Google Auth Platform, Get started:
   - App name: anything. Support email: the channel account.
   - Audience: **External**.
   - Contact email: the channel account.
   - Agree to the Google API Services User Data Policy, Create.
4. **Test user.** Google Auth Platform, Audience, Add users, add the channel account. Save.
5. **Client.** Google Auth Platform, Clients, Create client. Application type: **TVs and Limited Input devices**. Create. Copy the client ID and secret before you close the dialog; the secret is not shown again.
6. **Save the client.** Create `config/secrets/youtube-client.json` (the whole `config/secrets/` folder is gitignored):

   ```json
   {
     "installed": {
       "client_id": "PASTE CLIENT ID",
       "client_secret": "PASTE CLIENT SECRET",
       "token_uri": "https://oauth2.googleapis.com/token",
       "device_auth_uri": "https://oauth2.googleapis.com/device/code"
     }
   }
   ```

7. **Config.** In `config/pipeline.json`:

   ```json
   "youtube": { "channelTitle": "Your Channel Name", "uploadVia": "studio" }
   ```

   `channelTitle` must match the channel name exactly. Every API write checks it first and stops if the token belongs to a different channel.

8. **Authorize.** `npm run gnp -- yt-auth`. It prints a code. Open google.com/device signed in as the channel account, enter the code, pick the account, get past "Google hasn't verified this app" (that is your own app: Continue while in Testing, or Advanced and then "Go to ... (unsafe)" once published), and allow access. The command waits for approval; if it times out first, run it again. It ends by printing the channel name it authorized.
9. **Check.** `npm run gnp -- yt-channel` should print your channel and "matches youtube.channelTitle".

Why the TV client type: the device flow needs no web server and no browser redirect. The browser pane cannot open a `127.0.0.1` redirect, and the Linux VM cannot receive one from the host's browser, so the usual desktop loopback flow does not work here.

## Keep the token from expiring

While the consent screen's publishing status is **Testing**, Google expires refresh tokens after 7 days. `yt-auth` then fails with `invalid_grant` and you have to authorize again.

To stop that, publish the app: Google Auth Platform, Audience, Publish app. Google first wants the Branding page complete (home page and privacy policy links). This repo's `PRIVACY.md` can serve as the privacy policy link if your fork is public. Publishing does not mean verification: the app stays unverified, you keep clicking past the warning, and it works for your own account. The console warns that sensitive scopes need verification; for a personal tool under the 100 user cap you can still publish and use it unverified.

A token issued during Testing keeps its 7 day life. Run `yt-auth --new` once after publishing.

## Commands

| Command | What it does | Quota |
|---|---|---|
| `yt-auth [--new]` | Device code, wait for approval, save refresh token | none |
| `yt-channel` | Which channel the token belongs to | 1 |
| `yt-test-upload [file]` | One private test video (a 5 second test pattern if no file) | 1 upload |
| `yt-upload <vodId>` | Resumable private uploads of the session's matches and Shorts. Call again until it says done. | 1 upload per video |
| `yt-sync <vodId>` | After a Studio upload: match outputs to channel uploads by exact title, record ids, verify fields | a few units |
| `yt-publish <vodId> <videoId> ...` | Make only the named ids public | about 50 per video |

Default quota is 10,000 units a day for most calls, plus separate buckets of 100 `videos.insert` and 100 `search.list` calls a day. A game night uses a small part of that.

## How uploads survive the shell time limit

Shell calls are capped near 180 seconds, so `yt-upload` sends 8 MiB chunks until its budget runs out, saves its place in `data/sessions/<vodId>/youtube-upload.json`, and exits. The next call asks Google how many bytes it holds and carries on. Upload sessions stay valid for about a week. Each finished video gets its id written to the manifest with `review: uploaded-private`.

## Safety

- Uploads are always private. The request body hard codes `privacyStatus: private` and not made for kids.
- `yt-publish` takes explicit ids only and skips any id that is not an output of the named session. It never publishes a whole session. The runbook rule still applies: only ids the creator named in chat.
- If YouTube keeps a video private after `yt-publish` (the unaudited lock), the command says so and leaves the manifest alone. Publish that one through Studio instead, or re-upload it in Studio.
- Secrets stay in `config/secrets/`, mode 600, gitignored. Never paste the client secret or a token into chat or a commit.
- To revoke access: myaccount.google.com/permissions, find the app, Remove access.

## The compliance audit

To lift the private lock (and to get more quota, if ever needed), submit the YouTube API Services Audit and Quota Extension Form: support.google.com/youtube/contact/yt_api_form. It asks for the API client, how it uses YouTube data, and the Cloud project number. Answer plainly: a single creator's own tool, uploading to and managing only their own channel, no other users, no data stored beyond video ids. YouTube reviews it by hand; there is no published turnaround.

Once it passes, set `uploadVia` to `"api"` and the runbook's upload step becomes `yt-upload`.

## Troubleshooting

- `Not authorized`: run `yt-auth`.
- `invalid_grant` on refresh: the token expired (Testing status) or was revoked. `yt-auth --new`.
- `Authorized channel is "X", expected "Y"`: the token belongs to another account or channel. `yt-auth --new` and pick the channel account.
- `quotaExceeded`: wait for the daily reset (midnight Pacific).
- `EPERM` on a file in `config/secrets/`: the VM may refuse deletes. The code empties the file instead; nothing to fix.
