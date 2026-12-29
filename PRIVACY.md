# Privacy policy

This policy covers the game night pipeline in this repository and the YouTube Data API client that ships with it.

## Who runs it

The pipeline is software a creator runs on their own computer, against their own YouTube channel. There is no hosted service, no server and no account with us. Each creator sets up their own Google Cloud project and OAuth client.

## What it accesses

With the creator's permission (Google's OAuth consent screen, scope `https://www.googleapis.com/auth/youtube`), the pipeline:

- reads the authorized channel's name, id and uploads list
- uploads videos the creator made from their own streams, always as private
- reads the title, description, privacy and processing status of those videos
- changes a video's privacy to public, only for videos the creator names

It does not read comments, subscribers, analytics, other channels' data, or anything outside YouTube.

## What it stores

On the creator's computer only:

- the OAuth refresh token and client credentials, in `config/secrets/` (excluded from git)
- YouTube video ids and the titles and descriptions the creator wrote, in each session's manifest

Nothing is sent anywhere except Google's and YouTube's APIs. Nothing is sold or shared.

## Removing access and data

- Revoke the pipeline's access at any time at https://myaccount.google.com/permissions
- Delete `config/secrets/` and the `data/` folder to remove everything stored locally

## Google and YouTube

The pipeline uses YouTube API Services. By using it you agree to the YouTube Terms of Service (https://www.youtube.com/t/terms). Google's handling of your data is covered by the Google Privacy Policy (https://policies.google.com/privacy). The pipeline's use of information received from Google APIs follows the Google API Services User Data Policy, including the Limited Use requirements.

## Changes

Changes to this policy are made in this file, and its git history shows every change.
