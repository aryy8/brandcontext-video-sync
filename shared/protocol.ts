import type { VideoInfo } from './videos';

/** Authoritative playback state owned by the server. All times in ms. */
export interface PlaybackState {
  /** Increments on every controller command. Clients ignore older versions. */
  version: number;
  videoId: string;
  playing: boolean;
  /** Media position (ms) at `anchorServerTime`. */
  anchorPositionMs: number;
  /** Server clock time (ms) at which `anchorPositionMs` was true. */
  anchorServerTimeMs: number;
  /** Session playback rate (normally 1). */
  rate: number;
  /** Media duration (ms) as reported by a display, or null if unknown. */
  durationMs: number | null;
}

export type DisplayStatus = 'loading' | 'playing' | 'paused' | 'buffering' | 'ended' | 'error';

export type CorrectionMode = 'none' | 'rate' | 'seek';

export interface NetworkSim {
  enabled: boolean;
  /** One-way added latency (ms). */
  latencyMs: number;
  /** Uniform random extra delay in [0, jitterMs] (ms). */
  jitterMs: number;
  /** Probability in [0, 1] that a message is dropped. */
  dropRate: number;
}

/** What a display reports about itself (client -> server). */
export interface DisplayReport {
  status: DisplayStatus;
  /** Local media position (ms). */
  positionMs: number;
  /** Display's estimate of the server clock when the position was sampled. */
  sampledAtServerMs: number;
  /** Effective playbackRate of the <video> element (includes nudging). */
  playbackRate: number;
  /** State version the display has applied. */
  appliedVersion: number;
  /** Half of the best recent clock-sync round trip, i.e. clock uncertainty. */
  clockUncertaintyMs: number;
  durationMs: number | null;
  /** Display-side view of its own drift (for cross-checking). */
  localDriftMs: number | null;
  correction: CorrectionMode;
  correctionCount: number;
}

/** Server-side record for one display, sent to controllers. */
export interface DisplayInfo {
  clientId: string;
  connectedAtMs: number;
  report: DisplayReport | null;
  reportReceivedAtMs: number | null;
  /** Server-computed drift: reported position - expected position at sample time. Negative = behind. */
  driftMs: number | null;
  /** True if no report has arrived recently. */
  stale: boolean;
  sim: NetworkSim;
}

export type ControllerCommand =
  | { type: 'select'; videoId: string }
  | { type: 'play' }
  | { type: 'pause' }
  | { type: 'seek'; positionMs: number }
  | { type: 'restart' };

export type ClientMessage =
  | { type: 'hello'; role: 'controller' | 'display'; clientId?: string }
  | { type: 'time_sync'; t0: number }
  | { type: 'command'; id: string; command: ControllerCommand }
  | { type: 'report'; report: DisplayReport }
  | { type: 'set_sim'; target: string; sim: NetworkSim };

export type ServerMessage =
  | {
      type: 'welcome';
      clientId: string;
      role: 'controller' | 'display';
      state: PlaybackState;
      serverTime: number;
      videos: VideoInfo[];
      sim: NetworkSim;
    }
  | { type: 'time_sync_reply'; t0: number; serverTime: number }
  | { type: 'state'; state: PlaybackState; serverTime: number }
  | { type: 'displays'; displays: DisplayInfo[]; expectedPositionMs: number; serverTime: number }
  | { type: 'sim'; sim: NetworkSim }
  | { type: 'command_ack'; id: string; version: number }
  | { type: 'error'; message: string };
