export type GameId = 'warzone' | 'gears-e-day' | 'unknown';

export type StageName = 'fetch' | 'segment' | 'score' | 'render' | 'upload';
export type StageStatus = 'pending' | 'running' | 'done' | 'failed' | 'skipped';

/** A match (Warzone) or round (Gears) inside a session, in seconds from VOD start. */
export interface Segment {
  index: number;
  game: GameId;
  kind: 'match' | 'round';
  start: number;
  end: number;
  label?: string;
  /** Warzone: when the result banner (2ND PLACE, VICTORY) came up. The cut can run on past it to the match summary. */
  resultAt?: number;
}

/** A moment worth keeping. Score is relative within one session. */
export interface Highlight {
  start: number;
  end: number;
  score: number;
  reasons: string[];
  segmentIndex?: number;
  /** Warzone: kills the clip can contain (dated counter steps, eliminations, squad wipes). 0 means the moment has no kill. */
  killEvidence?: number;
  /** Warzone: the stretch where the kills happen, inside start-end. Candidate frames are sampled here. */
  focus?: [number, number];
  /** Set when Claude reviews candidates. Render uses only flagged highlights when any are flagged. */
  use?: ('short' | 'reel')[];
}

export type OutputKind = 'full' | 'match' | 'highlight-reel' | 'short';
export type ReviewStatus = 'pending' | 'approved' | 'rejected' | 'uploaded-private' | 'public';

export interface OutputItem {
  id: string;
  kind: OutputKind;
  file: string;
  durationSec: number;
  title?: string;
  description?: string;
  tags?: string[];
  chapters?: { start: number; label: string }[];
  review: ReviewStatus;
  youtubeVideoId?: string;
}

export interface SessionManifest {
  vodId: string;
  twitchUrl: string;
  title: string;
  streamedAt: string;
  durationSec?: number;
  sourceFile?: string;
  stages: Record<StageName, { status: StageStatus; updatedAt: string; error?: string }>;
  segments: Segment[];
  highlights: Highlight[];
  outputs: OutputItem[];
  /** Set by clean once the session's video files are deleted. */
  cleanedAt?: string;
}

export interface PipelineConfig {
  twitchChannel: string;
  dataDir: string;
  games: Record<string, { titleMatch: string[] }>;
  shorts: { perMatch: number; maxSeconds: number; width: number; height: number };
  /** Highlight reel length. 0 turns the reel off. */
  highlights: { targetSeconds: number };
  /** YouTube Data API settings. See docs/youtube-api.md. */
  youtube?: {
    /** Exact channel name as YouTube shows it. Every API write checks the token belongs to this channel first. */
    channelTitle: string;
    /** "studio" until the API project passes YouTube's compliance audit, then "api". */
    uploadVia: 'studio' | 'api';
  };
}
