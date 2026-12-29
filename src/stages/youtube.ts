/**
 * YouTube Data API commands. See docs/youtube-api.md.
 *
 *   yt-auth [--new]            device code for google.com/device, then wait for approval; call again to keep waiting
 *   yt-channel                 which channel the token belongs to
 *   yt-test-upload [file]      upload one private test video to prove the upload path
 *   yt-upload <vodId>          resumable private uploads of a session's outputs (needs youtube.uploadVia "api")
 *   yt-sync <vodId>            after a Studio upload: match outputs to channel uploads by title, record ids, verify fields
 *   yt-publish <vodId> <id..>  make only the named video ids public
 */
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { run } from '../lib/exec.ts';
import { writeManifest, sessionDir } from '../manifest.ts';
import type { OutputItem, PipelineConfig, SessionManifest } from '../types.ts';
import {
  assertChannel,
  myChannel,
  pendingDeviceAuth,
  pollDeviceAuth,
  startDeviceAuth,
  recentUploads,
  setPrivacy,
  uploadResumable,
  videos,
  type UploadState,
} from '../lib/youtube.ts';

const budgetDeadline = () => Date.now() + Number(process.env.GNP_BUDGET_SEC ?? 150) * 1000;
const GAMING = '20';

export async function ytAuth(config: PipelineConfig, args: string[]): Promise<void> {
  let p = args.includes('--new') ? undefined : await pendingDeviceAuth();
  if (!p) {
    p = await startDeviceAuth();
    console.log(`Go to ${p.verification_url} signed in as the channel's Google account and enter the code: ${p.user_code}`);
    console.log('Waiting for approval. If this call ends first, run yt-auth again to keep waiting.');
  } else console.log(`Still waiting on code ${p.user_code} at ${p.verification_url}`);
  const r = await pollDeviceAuth(Date.now() + Number(process.env.GNP_BUDGET_SEC ?? 150) * 1000);
  if (r === 'waiting') return console.log('yt-auth partial: not approved yet, run it again');
  if (r !== 'authorized') throw new Error(`yt-auth ${r}. Run yt-auth --new for a fresh code.`);
  const c = await myChannel();
  const want = config.youtube?.channelTitle;
  console.log(`authorized as channel "${c.title}" (${c.id})${want && want !== c.title ? `  WARNING: expected "${want}"` : ''}`);
}

export async function ytChannel(config: PipelineConfig): Promise<void> {
  const c = await myChannel();
  const want = config.youtube?.channelTitle;
  console.log(`${c.title}  ${c.id}  uploads playlist ${c.uploadsPlaylistId}`);
  if (want) console.log(c.title === want ? 'matches youtube.channelTitle' : `DOES NOT MATCH youtube.channelTitle "${want}"`);
}

export async function ytTestUpload(config: PipelineConfig, args: string[]): Promise<void> {
  await assertChannel(config.youtube?.channelTitle);
  const stateFile = path.join(config.dataDir, 'youtube-test-upload.json');
  let s: UploadState | undefined;
  try {
    s = JSON.parse(await readFile(stateFile, 'utf8')) as UploadState;
  } catch {}
  if (!s || (args[0] && s.file !== path.resolve(args[0]))) {
    let file = args[0] ? path.resolve(args[0]) : path.join(config.dataDir, 'youtube-test.mp4');
    if (!args[0]) {
      await run('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=size=1280x720:rate=30:duration=5', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=5', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', file]);
    }
    s = { file, size: 0 };
  }
  const save = () => writeFile(stateFile, JSON.stringify(s, null, 2) + '\n');
  const r = await uploadResumable(s, { title: 'API test upload', description: 'Pipeline test. Safe to delete.', categoryId: GAMING }, budgetDeadline(), save);
  if (!r.done) return console.log(`test upload partial: ${r.sent} of ${s.size} bytes, run again`);
  const [v] = await videos([r.videoId]);
  console.log(`test video ${r.videoId}  privacy ${v?.privacyStatus}  upload ${v?.uploadStatus}${v?.rejectionReason ? `  rejected: ${v.rejectionReason}` : ''}`);
}

function uploadable(m: SessionManifest): OutputItem[] {
  return m.outputs.filter((o) => (o.kind === 'match' || o.kind === 'short') && (o.review === 'pending' || o.review === 'approved'));
}

export async function ytUpload(config: PipelineConfig, m: SessionManifest): Promise<void> {
  if (config.youtube?.uploadVia !== 'api') {
    throw new Error(
      'yt-upload is off: youtube.uploadVia is not "api". Until the API project passes the YouTube compliance audit, ' +
        'API uploads are locked private for good, so upload in Studio and run yt-sync instead.',
    );
  }
  await assertChannel(config.youtube.channelTitle);
  const stateFile = path.join(sessionDir(config.dataDir, m.vodId), 'youtube-upload.json');
  let state: Record<string, UploadState> = {};
  try {
    state = JSON.parse(await readFile(stateFile, 'utf8'));
  } catch {}
  const save = () => writeFile(stateFile, JSON.stringify(state, null, 2) + '\n');
  const deadline = budgetDeadline();
  const todo = uploadable(m).filter((o) => !o.youtubeVideoId);
  for (const o of todo) {
    if (!o.title) throw new Error(`${o.id} has no title; run copy first`);
    if (Date.now() > deadline - 10_000) break;
    const s = (state[o.id] ??= { file: o.file, size: 0 });
    console.log(`-- ${o.id}  ${o.title}`);
    const r = await uploadResumable(
      s,
      { title: o.title, description: o.description ?? '', tags: o.tags, categoryId: GAMING },
      deadline,
      save,
    );
    if (!r.done) {
      console.log(`   ${Math.round((100 * r.sent) / s.size)}% (${r.sent} of ${s.size} bytes)`);
      break;
    }
    o.youtubeVideoId = r.videoId;
    o.review = 'uploaded-private';
    await writeManifest(config.dataDir, m);
    console.log(`   done: ${r.videoId} (private)`);
  }
  const left = uploadable(m).filter((o) => !o.youtubeVideoId).length;
  if (left) return console.log(`yt-upload partial: ${left} left, run again`);
  if (m.outputs.every((o) => o.review === 'uploaded-private' || o.review === 'public' || o.review === 'rejected')) {
    m.stages.upload = { status: 'done', updatedAt: new Date().toISOString() };
    await writeManifest(config.dataDir, m);
  }
  console.log('yt-upload done: everything is up as private');
}

/**
 * After a Studio upload: find each output on the channel by its exact title, record the id,
 * and check the title, description and made-for-kids setting stuck.
 */
export async function ytSync(config: PipelineConfig, m: SessionManifest): Promise<void> {
  const c = await assertChannel(config.youtube?.channelTitle);
  const uploads = await recentUploads(c, 150);
  const used = new Set(m.outputs.map((o) => o.youtubeVideoId).filter(Boolean));
  for (const o of m.outputs.filter((x) => x.kind === 'match' || x.kind === 'short')) {
    if (o.review === 'rejected' || o.youtubeVideoId || !o.title) continue;
    const hits = uploads.filter((u) => u.title === o.title && !used.has(u.id));
    if (hits.length === 1) {
      o.youtubeVideoId = hits[0]!.id;
      used.add(hits[0]!.id);
      if (o.review === 'pending' || o.review === 'approved') o.review = 'uploaded-private';
    } else if (hits.length > 1) console.log(`${o.id}: ${hits.length} uploads share the title "${o.title}", set it with mark`);
  }
  await writeManifest(config.dataDir, m);
  const ids = m.outputs.map((o) => o.youtubeVideoId).filter((x): x is string => !!x);
  const live = new Map((await videos(ids)).map((v) => [v.id, v]));
  for (const o of m.outputs.filter((x) => x.kind === 'match' || x.kind === 'short')) {
    if (o.review === 'rejected') continue;
    const v = o.youtubeVideoId ? live.get(o.youtubeVideoId) : undefined;
    if (!v) {
      console.log(`${o.id}  not found on the channel${o.youtubeVideoId ? ` (id ${o.youtubeVideoId})` : ''}`);
      continue;
    }
    const problems: string[] = [];
    if (v.title !== o.title) problems.push(`title is "${v.title}"`);
    if ((v.description ?? '').trim() !== (o.description ?? '').trim()) problems.push('description differs');
    if (v.selfDeclaredMadeForKids !== false && v.madeForKids !== false) problems.push('made for kids not set to no');
    if (v.uploadStatus !== 'processed' && v.uploadStatus !== 'uploaded') problems.push(`upload ${v.uploadStatus}${v.rejectionReason ? ` (${v.rejectionReason})` : ''}${v.failureReason ? ` (${v.failureReason})` : ''}`);
    console.log(`${o.id}  ${v.id}  ${v.privacyStatus}  ${v.uploadStatus}${problems.length ? `  CHECK: ${problems.join('; ')}` : '  ok'}`);
  }
  if (m.stages.upload.status !== 'done' && m.outputs.every((o) => o.review === 'uploaded-private' || o.review === 'public' || o.review === 'rejected')) {
    m.stages.upload = { status: 'done', updatedAt: new Date().toISOString() };
    await writeManifest(config.dataDir, m);
  }
}

/** Makes only the named ids public. The caller must have the creator's go-ahead for these exact ids. */
export async function ytPublish(config: PipelineConfig, m: SessionManifest, ids: string[]): Promise<void> {
  if (!ids.length) throw new Error('yt-publish needs the video ids the creator named. It never publishes a whole session.');
  await assertChannel(config.youtube?.channelTitle);
  for (const id of ids) {
    const o = m.outputs.find((x) => x.youtubeVideoId === id);
    if (!o) {
      console.log(`${id}  not an output of session ${m.vodId}, skipped`);
      continue;
    }
    const v = await setPrivacy(id, 'public');
    if (v.privacyStatus === 'public') {
      o.review = 'public';
      console.log(`${id}  public  ${o.title}`);
    } else {
      console.log(`${id}  still ${v.privacyStatus}: YouTube kept it locked (API uploads from an unaudited project stay private). Re-upload in Studio.`);
    }
  }
  await writeManifest(config.dataDir, m);
}
