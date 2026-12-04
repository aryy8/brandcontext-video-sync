import { expectedPosition } from '../../../shared/playback';
import type { CorrectionMode, DisplayReport, DisplayStatus, PlaybackState } from '../../../shared/protocol';
import { DEFAULT_CORRECTION, decideCorrection, type CorrectionConfig } from '../../../shared/correction';
import { findVideo } from '../../../shared/videos';
import type { SyncConnection } from './connection';

export interface DisplayDebug {
  status: DisplayStatus;
  positionMs: number;
  expectedMs: number | null;
  driftMs: number | null;
  correction: CorrectionMode;
  effectiveRate: number;
  appliedVersion: number;
  correctionCount: number;
  seekCount: number;
  autoplayBlocked: boolean;
  muted: boolean;
  lastEvent: string;
}

/**
 * Drives one <video> element from the authoritative server state and applies
 * drift correction locally.
 *
 * Media time source: requestVideoFrameCallback gives the mediaTime of the
 * frame currently on screen together with the time it was presented, which is
 * more precise than reading currentTime on a timer. Falls back to currentTime.
 */
export class DisplayEngine {
  private video: HTMLVideoElement;
  private conn: SyncConnection;
  private cfg: CorrectionConfig;

  private appliedVersion = -1;
  private loadedVideoId: string | null = null;
  private frameMediaTimeMs: number | null = null;
  private framePresentedAtMs: number | null = null; // performance.now() timeline
  private lastSeekAtMs: number | null = null;
  private settleUntilMs = 0;
  private correction: CorrectionMode = 'none';
  private correctionCount = 0;
  private seekCount = 0;
  private autoplayBlocked = false;
  private lastEvent = '';
  private loopTimer: number | null = null;
  private reportTimer: number | null = null;
  private listeners = new Set<() => void>();
  debug: DisplayDebug;

  constructor(video: HTMLVideoElement, conn: SyncConnection, cfg: CorrectionConfig = DEFAULT_CORRECTION) {
    this.video = video;
    this.conn = conn;
    this.cfg = cfg;
    this.debug = this.computeDebug();
    video.muted = true; // muted autoplay is allowed without a user gesture
    video.playsInline = true;
    video.preload = 'auto';

    for (const ev of ['loadedmetadata', 'canplay', 'playing', 'pause', 'waiting', 'seeking', 'seeked', 'ended', 'error']) {
      video.addEventListener(ev, () => {
        this.lastEvent = ev;
        if (ev === 'loadedmetadata') this.alignToState(true);
        this.publish();
      });
    }
    this.startFrameTracking();
  }

  subscribe = (l: () => void) => {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  };
  getDebug = () => this.debug;

  start(): void {
    this.stop();
    // Control loop at ~10 Hz; status reports at 4 Hz.
    this.loopTimer = window.setInterval(() => this.controlLoop(), 100);
    this.reportTimer = window.setInterval(() => this.sendReport(), 250);
  }

  stop(): void {
    if (this.loopTimer != null) clearInterval(this.loopTimer);
    if (this.reportTimer != null) clearInterval(this.reportTimer);
    this.loopTimer = this.reportTimer = null;
  }

  setMuted(muted: boolean): void {
    this.video.muted = muted;
    this.publish();
  }

  /** Retry play() after the browser blocked autoplay (needs a user gesture). */
  unlockAudio(): void {
    this.video.muted = false;
    this.autoplayBlocked = false;
    void this.video.play().catch(() => undefined);
    this.publish();
  }

  // ---------- media time ----------

  private startFrameTracking(): void {
    const v = this.video as HTMLVideoElement & {
      requestVideoFrameCallback?: (cb: (now: number, meta: { mediaTime: number; expectedDisplayTime: number }) => void) => number;
    };
    if (typeof v.requestVideoFrameCallback !== 'function') return;
    const onFrame = (_now: number, meta: { mediaTime: number; expectedDisplayTime: number }) => {
      this.frameMediaTimeMs = meta.mediaTime * 1000;
      this.framePresentedAtMs = meta.expectedDisplayTime;
      v.requestVideoFrameCallback!(onFrame);
    };
    this.frameHandle = v.requestVideoFrameCallback(onFrame);
  }

  /** Current media position in ms, extrapolated to "now" if playing. */
  positionMs(): number {
    const v = this.video;
    if (
      this.frameMediaTimeMs != null &&
      this.framePresentedAtMs != null &&
      !v.paused &&
      !v.seeking
    ) {
      const age = performance.now() - this.framePresentedAtMs;
      if (age >= 0 && age < 500) return this.frameMediaTimeMs + age * v.playbackRate;
    }
    return v.currentTime * 1000;
  }

  status(): DisplayStatus {
    const v = this.video;
    if (v.error) return 'error';
    if (v.readyState < 1 || this.loadedVideoId == null) return 'loading';
    if (v.seeking || v.readyState < 3) return 'buffering';
    if (v.ended) return 'ended';
    if (this.autoplayBlocked) return 'paused';
    return v.paused ? 'paused' : 'playing';
  }

  // ---------- control ----------

  private expectedNow(state: PlaybackState): number {
    return expectedPosition(state, this.conn.serverNow());
  }

  private controlLoop(): void {
    const state = this.conn.snapshot.state;
    if (!state) return;

    if (state.videoId !== this.loadedVideoId) {
      this.loadVideo(state.videoId);
      return;
    }

    if (state.version !== this.appliedVersion) {
      this.appliedVersion = state.version;
      this.alignToState(true);
      return;
    }

    this.correctDrift(state);
    this.publish();
  }

  private loadVideo(videoId: string): void {
    const info = findVideo(videoId);
    if (!info) return;
    this.loadedVideoId = videoId;
    this.frameMediaTimeMs = null;
    this.video.src = info.src;
    this.video.load();
    this.lastEvent = 'load ' + videoId;
  }

  /**
   * Apply the authoritative state from scratch: jump to the expected
   * position and match play/pause. Used for new versions and after load.
   */
  private alignToState(hard: boolean): void {
    const state = this.conn.snapshot.state;
    if (!state || this.video.readyState < 1) return;
    this.appliedVersion = state.version;
    const target = this.expectedNow(state);
    if (hard || Math.abs(this.positionMs() - target) > this.cfg.deadZoneMs) {
      this.seekTo(target);
    }
    this.setRate(state.rate);
    this.correction = 'none';
    this.settleUntilMs = performance.now() + this.cfg.settleMs;
    this.matchPlayPause(state);
    this.publish();
  }

  private seekTo(positionMs: number): void {
    const v = this.video;
    const duration = Number.isFinite(v.duration) ? v.duration * 1000 : Infinity;
    v.currentTime = Math.max(0, Math.min(positionMs, duration)) / 1000;
    this.frameMediaTimeMs = null;
  }

  private setRate(rate: number): void {
    if (Math.abs(this.video.playbackRate - rate) > 0.001) this.video.playbackRate = rate;
  }

  private matchPlayPause(state: PlaybackState): void {
    const v = this.video;
    const atEnd = state.durationMs != null && this.expectedNow(state) >= state.durationMs;
    if (state.playing && !atEnd) {
      if (v.paused) {
        v.play().then(
          () => {
            this.autoplayBlocked = false;
          },
          () => {
            this.autoplayBlocked = true;
            this.publish();
          },
        );
      }
    } else if (!v.paused) {
      v.pause();
    }
  }

  private correctDrift(state: PlaybackState): void {
    const v = this.video;
    this.matchPlayPause(state);
    if (v.readyState < 1 || v.seeking) return;

    const drift = this.positionMs() - this.expectedNow(state);
    const nowMs = performance.now();
    const decision = decideCorrection(
      {
        driftMs: drift,
        sessionPlaying: state.playing,
        nowMs,
        lastSeekAtMs: this.lastSeekAtMs,
        settleUntilMs: this.settleUntilMs,
      },
      this.cfg,
    );

    if (decision.mode === 'seek') {
      this.seekTo(this.expectedNow(state));
      this.lastSeekAtMs = nowMs;
      this.settleUntilMs = nowMs + this.cfg.settleMs;
      this.seekCount += 1;
      this.setRate(state.rate);
    } else {
      this.setRate(state.rate * decision.rateMultiplier);
    }

    if (decision.mode !== 'none' && this.correction === 'none') this.correctionCount += 1;
    this.correction = decision.mode;
  }

  // ---------- reporting ----------

  private sendReport(): void {
    const state = this.conn.snapshot.state;
    if (!state || this.conn.snapshot.connection !== 'connected') return;
    const sampledAtServerMs = this.conn.serverNow();
    const positionMs = this.positionMs();
    const expected = expectedPosition(state, sampledAtServerMs);
    const durationMs =
      Number.isFinite(this.video.duration) && this.video.duration > 0 ? this.video.duration * 1000 : null;
    const report: DisplayReport = {
      status: this.status(),
      positionMs,
      sampledAtServerMs,
      playbackRate: this.video.playbackRate,
      appliedVersion: this.appliedVersion,
      clockUncertaintyMs: this.conn.clock.uncertaintyMs,
      durationMs,
      localDriftMs: positionMs - expected,
      correction: this.correction,
      correctionCount: this.correctionCount,
    };
    this.conn.send({ type: 'report', report });
  }

  private computeDebug(): DisplayDebug {
    const state = this.conn.snapshot.state;
    const positionMs = this.video ? this.positionMs() : 0;
    const expected = state ? this.expectedNow(state) : null;
    return {
      status: this.video ? this.status() : 'loading',
      positionMs,
      expectedMs: expected,
      driftMs: expected == null ? null : positionMs - expected,
      correction: this.correction,
      effectiveRate: this.video ? this.video.playbackRate : 1,
      appliedVersion: this.appliedVersion,
      correctionCount: this.correctionCount,
      seekCount: this.seekCount,
      autoplayBlocked: this.autoplayBlocked,
      muted: this.video ? this.video.muted : true,
      lastEvent: this.lastEvent,
    };
  }

  private publish(): void {
    this.debug = this.computeDebug();
    for (const l of this.listeners) l();
  }
}
