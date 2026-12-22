/**
 * YouTube Data API v3 over plain fetch: OAuth device flow (a short code typed at google.com/device, so no
 * local web server or browser redirect is needed), token refresh, resumable uploads that survive across short shell calls, and a few read and update calls.
 *
 * Secrets live in config/secrets/ (gitignored):
 *   youtube-client.json   the OAuth client from Google Cloud ("TVs and Limited Input devices" type)
 *   youtube-token.json    refresh token written by `gnp yt-auth`
 *   youtube-auth.json     the device code while an auth is in flight
 */
import { chmod, mkdir, open, readFile, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { ROOT } from '../config.ts';

const SECRETS = path.join(ROOT, 'config', 'secrets');
const CLIENT_FILE = path.join(SECRETS, 'youtube-client.json');
const TOKEN_FILE = path.join(SECRETS, 'youtube-token.json');
const PENDING_FILE = path.join(SECRETS, 'youtube-auth.json');
const API = 'https://www.googleapis.com/youtube/v3';
const UPLOAD_API = 'https://www.googleapis.com/upload/youtube/v3/videos';
/** One scope covers upload, list and update for the signed-in channel. */
export const SCOPE = 'https://www.googleapis.com/auth/youtube';
/** Resumable chunks must be a multiple of 256 KiB. */
const CHUNK = 32 * 256 * 1024;

interface Client { client_id: string; client_secret: string; token_uri: string; device_auth_uri?: string }
interface Token { refresh_token: string; access_token?: string; expires_at?: number; scope?: string }

async function readJson<T>(file: string): Promise<T | undefined> {
  try {
    return JSON.parse(await readFile(file, 'utf8')) as T;
  } catch {
    return undefined;
  }
}

async function writeSecret(file: string, data: unknown): Promise<void> {
  await mkdir(SECRETS, { recursive: true });
  await writeFile(file, JSON.stringify(data, null, 2) + '\n');
  await chmod(file, 0o600);
}

async function loadClient(): Promise<Client> {
  const raw = await readJson<{ installed?: Client }>(CLIENT_FILE);
  if (!raw?.installed?.client_id) throw new Error(`No OAuth client at ${path.relative(ROOT, CLIENT_FILE)}. See docs/youtube-api.md.`);
  return raw.installed;
}

/** Removes the in-flight device code. Some mounts refuse deletes, so it falls back to emptying the file. */
async function clearPending(): Promise<void> {
  try {
    await rm(PENDING_FILE, { force: true });
  } catch {
    await writeSecret(PENDING_FILE, {});
  }
}

interface Pending { device_code: string; user_code: string; verification_url: string; interval: number; expires_at: number }

async function saveToken(body: Record<string, unknown>): Promise<void> {
  await writeSecret(TOKEN_FILE, {
    refresh_token: body.refresh_token,
    access_token: body.access_token,
    expires_at: Date.now() + Number(body.expires_in ?? 0) * 1000,
    scope: body.scope,
    createdAt: new Date().toISOString(),
  });
}

/** Starts a device authorization: returns the code to type at the verification URL. */
export async function startDeviceAuth(): Promise<Pending> {
  const client = await loadClient();
  const res = await fetch(client.device_auth_uri ?? 'https://oauth2.googleapis.com/device/code', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: client.client_id, scope: SCOPE }),
  });
  const body = (await res.json()) as Record<string, unknown>;
  if (!res.ok || typeof body.device_code !== 'string') throw new Error(`Device code request failed: ${res.status} ${JSON.stringify(body)}`);
  const pending: Pending = {
    device_code: body.device_code,
    user_code: String(body.user_code),
    verification_url: String(body.verification_url ?? body.verification_uri),
    interval: Number(body.interval ?? 5),
    expires_at: Date.now() + Number(body.expires_in ?? 1800) * 1000,
  };
  await writeSecret(PENDING_FILE, pending);
  return pending;
}

export async function pendingDeviceAuth(): Promise<Pending | undefined> {
  const p = await readJson<Pending>(PENDING_FILE);
  return p?.device_code && p.expires_at > Date.now() + 15_000 ? p : undefined;
}

/** Polls until the code is approved, denied, expired, or the deadline passes. Safe to call again. */
export async function pollDeviceAuth(deadline: number): Promise<'authorized' | 'waiting' | 'denied' | 'expired'> {
  const client = await loadClient();
  const p = await readJson<Pending>(PENDING_FILE);
  if (!p?.device_code) return 'expired';
  let interval = p.interval;
  while (Date.now() < Math.min(deadline, p.expires_at)) {
    const res = await fetch(client.token_uri, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: client.client_id,
        client_secret: client.client_secret,
        device_code: p.device_code,
        grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
      }),
    });
    const body = (await res.json()) as Record<string, unknown>;
    if (res.ok && typeof body.refresh_token === 'string') {
      await saveToken(body);
      await clearPending();
      return 'authorized';
    }
    if (body.error === 'access_denied') {
      await clearPending();
      return 'denied';
    }
    if (body.error === 'expired_token') {
      await clearPending();
      return 'expired';
    }
    if (body.error === 'slow_down') interval += 5;
    else if (body.error !== 'authorization_pending') throw new Error(`Device token poll failed: ${res.status} ${JSON.stringify(body)}`);
    await new Promise((r) => setTimeout(r, interval * 1000));
  }
  return p.expires_at <= Date.now() ? 'expired' : 'waiting';
}

async function accessToken(): Promise<string> {
  const token = await readJson<Token>(TOKEN_FILE);
  if (!token?.refresh_token) throw new Error('Not authorized. Run `gnp yt-auth`.');
  if (token.access_token && (token.expires_at ?? 0) > Date.now() + 60_000) return token.access_token;
  const client = await loadClient();
  const res = await fetch(client.token_uri, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      refresh_token: token.refresh_token,
      client_id: client.client_id,
      client_secret: client.client_secret,
      grant_type: 'refresh_token',
    }),
  });
  const body = (await res.json()) as Record<string, unknown>;
  if (!res.ok || typeof body.access_token !== 'string') {
    const hint = body.error === 'invalid_grant' ? ' The refresh token expired or was revoked. Run `gnp yt-auth` again.' : '';
    throw new Error(`Token refresh failed: ${res.status} ${JSON.stringify(body.error ?? body)}.${hint}`);
  }
  await writeSecret(TOKEN_FILE, { ...token, access_token: body.access_token, expires_at: Date.now() + Number(body.expires_in ?? 0) * 1000 });
  return body.access_token;
}

async function api<T>(method: string, pathAndQuery: string, body?: unknown): Promise<T> {
  const res = await fetch(`${API}/${pathAndQuery}`, {
    method,
    headers: { authorization: `Bearer ${await accessToken()}`, ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`YouTube ${method} ${pathAndQuery.split('?')[0]}: ${res.status} ${text.slice(0, 500)}`);
  return (text ? JSON.parse(text) : {}) as T;
}

export interface Channel { id: string; title: string; uploadsPlaylistId: string }

export async function myChannel(): Promise<Channel> {
  const r = await api<{ items?: { id: string; snippet: { title: string }; contentDetails: { relatedPlaylists: { uploads: string } } }[] }>(
    'GET',
    'channels?part=snippet,contentDetails&mine=true',
  );
  const c = r.items?.[0];
  if (!c) throw new Error('The authorized account has no YouTube channel');
  return { id: c.id, title: c.snippet.title, uploadsPlaylistId: c.contentDetails.relatedPlaylists.uploads };
}

/** Throws unless the token belongs to the expected channel. Every write calls this first. */
export async function assertChannel(expectedTitle: string | undefined): Promise<Channel> {
  if (!expectedTitle) throw new Error('Set youtube.channelTitle in config/pipeline.json so uploads can check the channel');
  const c = await myChannel();
  if (c.title !== expectedTitle) throw new Error(`Authorized channel is "${c.title}", expected "${expectedTitle}". Stopping.`);
  return c;
}

export interface VideoStatus {
  id: string;
  title: string;
  description: string;
  privacyStatus: string;
  uploadStatus: string;
  madeForKids?: boolean;
  selfDeclaredMadeForKids?: boolean;
  rejectionReason?: string;
  failureReason?: string;
}

export async function videos(ids: string[]): Promise<VideoStatus[]> {
  const out: VideoStatus[] = [];
  for (let i = 0; i < ids.length; i += 50) {
    const r = await api<{ items?: { id: string; snippet: { title: string; description: string }; status: Record<string, unknown> }[] }>(
      'GET',
      `videos?part=snippet,status&id=${ids.slice(i, i + 50).join(',')}`,
    );
    for (const v of r.items ?? []) {
      out.push({
        id: v.id,
        title: v.snippet.title,
        description: v.snippet.description,
        privacyStatus: String(v.status.privacyStatus),
        uploadStatus: String(v.status.uploadStatus),
        madeForKids: v.status.madeForKids as boolean | undefined,
        selfDeclaredMadeForKids: v.status.selfDeclaredMadeForKids as boolean | undefined,
        rejectionReason: v.status.rejectionReason as string | undefined,
        failureReason: v.status.failureReason as string | undefined,
      });
    }
  }
  return out;
}

/** Newest uploads first, any privacy status. playlistItems.list costs 1 unit per page. */
export async function recentUploads(c: Channel, max = 100): Promise<{ id: string; title: string; publishedAt: string }[]> {
  const out: { id: string; title: string; publishedAt: string }[] = [];
  let page = '';
  while (out.length < max) {
    const r = await api<{ nextPageToken?: string; items?: { snippet: { title: string; publishedAt: string; resourceId: { videoId: string } } }[] }>(
      'GET',
      `playlistItems?part=snippet&maxResults=50&playlistId=${c.uploadsPlaylistId}${page ? `&pageToken=${page}` : ''}`,
    );
    for (const it of r.items ?? []) out.push({ id: it.snippet.resourceId.videoId, title: it.snippet.title, publishedAt: it.snippet.publishedAt });
    if (!r.nextPageToken) break;
    page = r.nextPageToken;
  }
  return out;
}

/** Sets one video's privacy. videos.update with part=status replaces every status field, so the rest is copied over. */
export async function setPrivacy(id: string, privacyStatus: 'public' | 'private' | 'unlisted'): Promise<VideoStatus> {
  const r = await api<{ items?: { id: string; status: Record<string, unknown> }[] }>('GET', `videos?part=status&id=${id}`);
  const cur = r.items?.[0];
  if (!cur) throw new Error(`Video ${id} not found on this channel`);
  const keep = ['embeddable', 'license', 'publicStatsViewable', 'selfDeclaredMadeForKids', 'containsSyntheticMedia'];
  const status: Record<string, unknown> = Object.fromEntries(keep.filter((k) => k in cur.status).map((k) => [k, cur.status[k]]));
  status.privacyStatus = privacyStatus;
  await api('PUT', 'videos?part=status', { id, status });
  const [after] = await videos([id]);
  if (!after) throw new Error(`Video ${id} vanished after update`);
  return after;
}

export interface UploadMeta {
  title: string;
  description: string;
  tags?: string[];
  categoryId: string;
}

/** Where one file's resumable upload stands. Saved after every chunk so the next shell call picks up from here. */
export interface UploadState {
  file: string;
  size: number;
  sessionUri?: string;
  startedAt?: string;
  videoId?: string;
}

type Progress = { done: true; videoId: string } | { done: false; sent: number };

/** Asks Google how much of the file it holds. 404 or 410 means the session expired and a new one is needed. */
async function queryOffset(s: UploadState): Promise<Progress | 'expired'> {
  const res = await fetch(s.sessionUri!, {
    method: 'PUT',
    headers: { authorization: `Bearer ${await accessToken()}`, 'content-length': '0', 'content-range': `bytes */${s.size}` },
  });
  if (res.status === 200 || res.status === 201) return { done: true, videoId: ((await res.json()) as { id: string }).id };
  if (res.status === 308) {
    const range = res.headers.get('range');
    return { done: false, sent: range ? Number(range.split('-')[1]) + 1 : 0 };
  }
  if (res.status === 404 || res.status === 410) return 'expired';
  throw new Error(`Upload status check failed: ${res.status} ${(await res.text()).slice(0, 300)}`);
}

async function startSession(s: UploadState, meta: UploadMeta): Promise<void> {
  const title = meta.title.replace(/[<>]/g, '').slice(0, 100);
  const res = await fetch(`${UPLOAD_API}?uploadType=resumable&part=snippet,status&notifySubscribers=false`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${await accessToken()}`,
      'content-type': 'application/json; charset=UTF-8',
      'x-upload-content-length': String(s.size),
      'x-upload-content-type': 'video/mp4',
    },
    body: JSON.stringify({
      snippet: { title, description: meta.description.replace(/[<>]/g, ''), tags: meta.tags, categoryId: meta.categoryId },
      // Always private. Going public is a separate, explicit step.
      status: { privacyStatus: 'private', selfDeclaredMadeForKids: false },
    }),
  });
  const loc = res.headers.get('location');
  if (!res.ok || !loc) throw new Error(`Could not start upload: ${res.status} ${(await res.text()).slice(0, 500)}`);
  s.sessionUri = loc;
  s.startedAt = new Date().toISOString();
}

/**
 * Sends as much of one file as fits before the deadline. Safe to call again: it asks Google where it left off.
 * Calls save() after every chunk.
 */
export async function uploadResumable(
  s: UploadState,
  meta: UploadMeta,
  deadline: number,
  save: () => Promise<void>,
  log: (msg: string) => void = console.log,
): Promise<Progress> {
  if (s.videoId) return { done: true, videoId: s.videoId };
  s.size = (await stat(s.file)).size;
  let sent = 0;
  if (s.sessionUri) {
    const q = await queryOffset(s);
    if (q === 'expired') s.sessionUri = undefined;
    else if (q.done) {
      s.videoId = q.videoId;
      await save();
      return q;
    } else sent = q.sent;
  }
  if (!s.sessionUri) {
    await startSession(s, meta);
    await save();
  }
  const fh = await open(s.file, 'r');
  try {
    while (Date.now() < deadline) {
      const len = Math.min(CHUNK, s.size - sent);
      const buf = Buffer.alloc(len);
      await fh.read(buf, 0, len, sent);
      let res: Response;
      try {
        res = await fetch(s.sessionUri!, {
          method: 'PUT',
          headers: {
            authorization: `Bearer ${await accessToken()}`,
            'content-length': String(len),
            'content-range': `bytes ${sent}-${sent + len - 1}/${s.size}`,
          },
          body: buf,
        });
      } catch (err) {
        // A dropped connection loses nothing: the next status check says where Google stopped.
        log(`chunk at ${sent} failed (${err instanceof Error ? err.message : err}), checking offset`);
        const q = await queryOffset(s);
        if (q === 'expired') throw new Error('Upload session expired mid upload; run again to start over');
        if (q.done) {
          s.videoId = q.videoId;
          await save();
          return q;
        }
        sent = q.sent;
        continue;
      }
      if (res.status === 200 || res.status === 201) {
        s.videoId = ((await res.json()) as { id: string }).id;
        await save();
        return { done: true, videoId: s.videoId };
      }
      if (res.status === 308) {
        const range = res.headers.get('range');
        sent = range ? Number(range.split('-')[1]) + 1 : 0;
        await save();
        continue;
      }
      if (res.status >= 500) {
        log(`server ${res.status} at ${sent}, retrying from the confirmed offset`);
        await new Promise((r) => setTimeout(r, 3000));
        const q = await queryOffset(s);
        if (q === 'expired') throw new Error('Upload session expired; run again to start over');
        if (q.done) {
          s.videoId = q.videoId;
          await save();
          return q;
        }
        sent = q.sent;
        continue;
      }
      throw new Error(`Upload chunk failed: ${res.status} ${(await res.text()).slice(0, 500)}`);
    }
  } finally {
    await fh.close();
  }
  return { done: false, sent };
}
