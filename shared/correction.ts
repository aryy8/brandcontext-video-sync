import type { CorrectionMode } from './protocol';

/**
 * Drift = reported position - expected position.
 *   negative => display is BEHIND the session
 *   positive => display is AHEAD of the session
 */
export interface CorrectionConfig {
  /** |drift| at or below this: do nothing (dead zone). */
  deadZoneMs: number;
  /** |drift| above this: hard seek instead of rate nudging. */
  seekThresholdMs: number;
  /** Proportional gain: fractional rate change per ms of drift beyond the dead zone. */
  rateGainPerMs: number;
  /** Max fractional rate change while nudging (0.1 = +/-10%). */
  maxRateAdjust: number;
  /** Minimum time between two hard seeks on the same display. */
  seekCooldownMs: number;
  /** Extra grace after a new state version (play/seek/video change). */
  settleMs: number;
  /**
   * EMA factor for smoothing the measured drift before deciding. Smooths
   * timer/seek jitter; kept high enough that the loop reacts within ~0.5 s.
   */
  smoothing: number;
  /** Never set the video playbackRate below this while playing. */
  minPlaybackRate: number;
}

export const DEFAULT_CORRECTION: CorrectionConfig = {
  deadZoneMs: 20,
  seekThresholdMs: 200,
  // Proportional gain: fractional rate change per ms of drift outside the dead zone.
  rateGainPerMs: 0.0005,
  maxRateAdjust: 0.15,
  seekCooldownMs: 2000,
  settleMs: 500,
  smoothing: 0.5,
  minPlaybackRate: 0.25,
};

export interface CorrectionInput {
  driftMs: number;
  /** Session is playing (rate nudging only makes sense while playing). */
  sessionPlaying: boolean;
  /** Now, on the display's monotonic/local clock. */
  nowMs: number;
  lastSeekAtMs: number | null;
  /** Local time before which corrections are suppressed (settling). */
  settleUntilMs: number;
}

export interface CorrectionDecision {
  mode: CorrectionMode;
  /** Multiplier applied on top of the session rate (1 = no change). */
  rateMultiplier: number;
}

export function decideCorrection(
  input: CorrectionInput,
  cfg: CorrectionConfig = DEFAULT_CORRECTION,
): CorrectionDecision {
  const { driftMs } = input;
  const abs = Math.abs(driftMs);

  if (!Number.isFinite(driftMs) || input.nowMs < input.settleUntilMs) {
    return { mode: 'none', rateMultiplier: 1 };
  }

  if (abs > cfg.seekThresholdMs) {
    const coolingDown =
      input.lastSeekAtMs != null && input.nowMs - input.lastSeekAtMs < cfg.seekCooldownMs;
    if (!coolingDown) return { mode: 'seek', rateMultiplier: 1 };
    // Still far off but cooling down: nudge at max strength meanwhile.
  } else if (abs <= cfg.deadZoneMs || !input.sessionPlaying) {
    return { mode: 'none', rateMultiplier: 1 };
  }

  if (!input.sessionPlaying) return { mode: 'none', rateMultiplier: 1 };

  // Behind (drift < 0) => speed up; ahead => slow down.
  // Proportional control measured from the edge of the dead zone, capped so
  // the speed change stays imperceptible (+/-10% max).
  const adjust = Math.min(cfg.maxRateAdjust, cfg.rateGainPerMs * (abs - cfg.deadZoneMs));
  const rateMultiplier = driftMs < 0 ? 1 + adjust : 1 - adjust;
  return { mode: 'rate', rateMultiplier };
}
