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
 * The media position is read from video.currentTime (the element's media
 * clock). See positionMs() for why requestVideoFrameCallback was not used.
 */
const MAX_SEEK_COMPENSATION_MS = 250;
const MIN_SEEK_COMPENSATION_MS = 80;

export class DisplayEngine {
  private video: HTMLVideoElement;
  private conn: SyncConnection;
  private cfg: CorrectionConfig;

  private appliedVersion = -1;
  private loadedVideoId: string | null = null;
  private lastSeekAtMs: number | null = null;
  private settleUntilMs = 0;
  private correction: CorrectionMode = 'none';
  private correctionCount = 0;
  private seekCount = 0;
  private autoplayBlocked = false;
  private smoothedDriftMs: number | null = null;
  private debugStallUntilMs = 0;
  /** Measured duration of recent seeks (EMA), used to aim seeks ahead. */
  private seekLatencyEmaMs = 0;
  private pendingSeekStartedAtMs: number | null = null;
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
        if (ev === 'seeked' && this.pendingSeekStartedAtMs != null) {
          const took = performance.now() - this.pendingSeekStartedAtMs;
          this.pendingSeekStartedAtMs = null;
          if (took < 2000) this.seekLatencyEmaMs = this.seekLatencyEmaMs * 0.5 + took * 0.5;
        }
        this.publish();
      });
    }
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

  /**
   * Debug helper: freeze the video for `ms` to simulate a stall (slow disk,
   * decoder hiccup, tab throttling) and watch the correction bring it back.
   */
  simulateStall(ms: number): void {
    this.debugStallUntilMs = performance.now() + ms;
    this.video.pause();
  }

  private stallActive(): boolean {
    return performance.now() < this.debugStallUntilMs;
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

  /**
   * Current media position in ms, from the element's media clock.
   *
   * We also tried requestVideoFrameCallback (presented-frame mediaTime), but
   * in headless Chrome it trailed currentTime by 20-55 ms, which showed up
   * as phantom drift, so it was dropped.
   */
  positionMs(): number {
    return this.video.currentTime * 1000;
  }

  status(): DisplayStatus {
    const v = this.video;
    if (v.error) return 'error';
    if (v.readyState < 1 || this.loadedVideoId == null) return 'loading';
    if (v.seeking || v.readyState < 3) return 'buffering';
    if (v.ended) return 'ended';
    if (this.autoplayBlocked || this.stallActive()) return 'buffering';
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
    this.smoothedDriftMs = null;
    const target = this.expectedNow(state);
    if (hard || Math.abs(this.positionMs() - target) > this.cfg.deadZoneMs) {
      this.seekTo(target, state);
    }
    this.setRate(state.rate);
    this.correction = 'none';
    this.settleUntilMs = performance.now() + this.cfg.settleMs;
    this.matchPlayPause(state);
    this.publish();
  }

  /**
   * Seek to a position. While playing, the target is moved forward by the
   * time the seek itself usually takes to complete (measured EMA), because
   * the session keeps advancing while the element is seeking.
   */
  private seekTo(positionMs: number, state?: PlaybackState): void {
    const v = this.video;
    const playing = state ? state.playing : !v.paused;
    let target = positionMs;
    if (playing) {
      target +=
        Math.min(MAX_SEEK_COMPENSATION_MS, Math.max(MIN_SEEK_COMPENSATION_MS, this.seekLatencyEmaMs)) *
        (state?.rate ?? 1);
      this.pendingSeekStartedAtMs = performance.now();
    }
    const duration = Number.isFinite(v.duration) ? v.duration * 1000 : Infinity;
    v.currentTime = Math.max(0, Math.min(target, duration)) / 1000;
  }

  private setRate(rate: number): void {
    rate = Math.max(this.cfg.minPlaybackRate, rate);
    if (Math.abs(this.video.playbackRate - rate) > 0.001) this.video.playbackRate = rate;
  }

  private matchPlayPause(state: PlaybackState): void {
    const v = this.video;
    const atEnd = state.durationMs != null && this.expectedNow(state) >= state.durationMs;
    if (this.stallActive()) return;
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
    if (v.readyState < 1 || v.seeking || this.stallActive()) return;

    const rawDrift = this.positionMs() - this.expectedNow(state);
    this.smoothedDriftMs =
      this.smoothedDriftMs == null
        ? rawDrift
        : this.smoothedDriftMs * (1 - this.cfg.smoothing) + rawDrift * this.cfg.smoothing;
    const drift = this.smoothedDriftMs;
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
      this.seekTo(this.expectedNow(state), state);
      this.smoothedDriftMs = null;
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
