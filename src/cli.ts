import { existsSync } from 'node:fs';
import path from 'node:path';
import { loadConfig, ROOT } from './config.ts';
import { listSessions, readManifest } from './manifest.ts';
import type { PipelineConfig, SessionManifest } from './types.ts';
import { discover, fetchSource } from './stages/fetch.ts';
import { segment } from './stages/segment.ts';
import { score } from './stages/score.ts';
import { render } from './stages/render.ts';
import { clean } from './stages/clean.ts';
import { candidates, checkShorts, copy, mark, pick, sheet, uploadFolder } from './stages/review.ts';
import { ytAuth, ytChannel, ytPublish, ytSync, ytTestUpload, ytUpload } from './stages/youtube.ts';

const USAGE = `usage: npm run gnp -- <command> [vodId] [args]
  status                 every session, its stage states and the next step
  discover               list new Twitch VODs and create manifests
  run <vodId>            fetch, segment and score in order until the time budget runs out; call again until it says to review
  fetch|segment|score|render <vodId>   one stage
  candidates <vodId>     one contact sheet per match of the top candidates (each holds a kill), frames sit around the kill
  check <vodId>          after render: one sheet with a row of frames per Short, to confirm a kill is on screen
  pick <vodId> <idx>[:start-end] ...   flag highlights as Shorts
  copy <vodId>           draft titles and descriptions into the manifest (built-in games only)
  sheet <vodId> <startSec> <endSec> [count]   contact sheet of evenly spaced frames, for finding match boundaries by eye
  upload-folder <vodId>  readable links for the YouTube file picker in batches of 15, plus upload.json
  mark <vodId> <outputId|matches|shorts|all> youtube=<id> review=<status>   record Studio results
  clean <vodId> [--force]  delete the session's video files once everything is public
  yt-auth [--new]        YouTube API: device code to enter at google.com/device, waits for approval; call again to keep waiting
  yt-channel             YouTube API: which channel the token belongs to
  yt-test-upload [file]  YouTube API: one private test upload
  yt-upload <vodId>      YouTube API: resumable private uploads (needs youtube.uploadVia "api"); call again until done
  yt-sync <vodId>        YouTube API: after a Studio upload, record ids by title and verify title, description, kids setting
  yt-publish <vodId> <videoId> ...   YouTube API: make only these ids public`;

type Stage = (c: PipelineConfig, m: SessionManifest) => Promise<void | 'partial'>;
const STAGES: Record<string, Stage> = { fetch: fetchSource, segment, score, render };

/** What a session needs next, in words a Claude session can act on. */
function nextStep(m: SessionManifest, config: PipelineConfig): string {
  const s = m.stages;
  if (m.cleanedAt) return 'cleaned, nothing to do';
  for (const name of ['fetch', 'segment', 'score'] as const) {
    if (s[name].status === 'failed') return `${name} failed: ${s[name].error ?? ''}`.slice(0, 200);
    if (s[name].status !== 'done') return `run ${m.vodId}`;
  }
  if (!m.highlights.some((h) => h.use?.length)) return `candidates ${m.vodId}, review, then pick`;
  if (s.render.status !== 'done' || !m.outputs.some((o) => o.kind === 'short')) return `render ${m.vodId}`;
  if (m.outputs.some((o) => !o.title)) return `copy ${m.vodId}, tighten the drafts, show the creator`;
  if (m.outputs.some((o) => o.review === 'pending' || o.review === 'approved')) {
    return config.youtube?.uploadVia === 'api'
      ? `yt-upload ${m.vodId} until done`
      : `upload-folder ${m.vodId}, then upload private in YouTube Studio${config.youtube ? `, then yt-sync ${m.vodId}` : ''}`;
  }
  if (m.outputs.some((o) => o.review === 'uploaded-private')) return 'waiting on the creator to say which videos go public';
  return `all public; clean ${m.vodId} once the creator says they are happy`;
}

/** Runs fetch, segment, score in order inside one shell call's budget. */
async function runAll(config: PipelineConfig, m: SessionManifest): Promise<void | 'partial'> {
  const budgetSec = Number(process.env.GNP_BUDGET_SEC ?? 150);
  const deadline = Date.now() + budgetSec * 1000;
  process.env.GNP_DEADLINE = String(deadline);
  for (const name of ['fetch', 'segment', 'score'] as const) {
    if (m.stages[name].status === 'done') continue;
    if (Date.now() > deadline - 20_000) return 'partial';
    console.log(`-- ${name}`);
    const result = await STAGES[name]!(config, m);
    if (result === 'partial') return 'partial';
  }
  console.log(`next: ${nextStep(m, config)}`);
}

async function main(): Promise<void> {
  const [cmd, vodId, ...args] = process.argv.slice(2);
  const config = await loadConfig();

  if (cmd === 'discover') {
    const found = await discover(config);
    console.log(found.length ? found.map((m) => `${m.vodId}  ${m.title}`).join('\n') : 'no new VODs');
    return;
  }
  if (cmd === 'yt-auth') return ytAuth(config, vodId ? [vodId, ...args] : []);
  if (cmd === 'yt-channel') return ytChannel(config);
  if (cmd === 'yt-test-upload') return ytTestUpload(config, vodId ? [vodId] : []);
  if (cmd === 'status') {
    if (!existsSync(path.join(ROOT, 'config', 'creator-profile.md'))) {
      console.log('NOTE: config/creator-profile.md is missing. Run the game-night-setup skill before the first run.');
    }
    for (const id of await listSessions(config.dataDir)) {
      const m = await readManifest(config.dataDir, id);
      if (!m) continue;
      const stages = Object.entries(m.stages).map(([k, v]) => `${k}:${v.status}`).join(' ');
      console.log(`${id}  ${m.streamedAt.slice(0, 10)}  ${stages}  ${m.title}\n  next: ${nextStep(m, config)}`);
    }
    return;
  }

  if (!cmd || !vodId) {
    console.log(USAGE);
    process.exitCode = 1;
    return;
  }
  const m = await readManifest(config.dataDir, vodId);
  if (!m) throw new Error(`no manifest for ${vodId}, run discover first`);

  switch (cmd) {
    case 'run': {
      const r = await runAll(config, m);
      if (r === 'partial') console.log(`run partial for ${vodId}, run it again`);
      return;
    }
    case 'candidates':
      return candidates(config, m);
    case 'check':
      return checkShorts(config, m);
    case 'pick':
      return pick(config, m, args);
    case 'copy':
      return copy(config, m);
    case 'sheet':
      return sheet(config, m, args);
    case 'upload-folder':
      return uploadFolder(config, m);
    case 'mark':
      return mark(config, m, args);
    case 'yt-upload':
      return ytUpload(config, m);
    case 'yt-sync':
      return ytSync(config, m);
    case 'yt-publish':
      return ytPublish(config, m, args);
    case 'clean':
      return clean(config, m, args.includes('--force'));
  }

  const stage = STAGES[cmd];
  if (!stage) {
    console.log(USAGE);
    process.exitCode = 1;
    return;
  }
  const result = await stage(config, m);
  console.log(result === 'partial' ? `${cmd} partial for ${vodId}, run it again` : `${cmd} done for ${vodId}`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
