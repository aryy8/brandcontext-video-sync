import { describe, expect, it } from 'vitest';
import { DEFAULT_CORRECTION, decideCorrection } from '../shared/correction';

const base = {
  sessionPlaying: true,
  nowMs: 10000,
  lastSeekAtMs: null,
  settleUntilMs: 0,
};

describe('decideCorrection', () => {
  it('does nothing inside the dead zone', () => {
    expect(decideCorrection({ ...base, driftMs: 0 }).mode).toBe('none');
    expect(decideCorrection({ ...base, driftMs: -DEFAULT_CORRECTION.deadZoneMs }).mode).toBe('none');
    expect(decideCorrection({ ...base, driftMs: 15 }).mode).toBe('none');
  });

  it('speeds up a display that is behind (negative drift)', () => {
    const d = decideCorrection({ ...base, driftMs: -100 });
    expect(d.mode).toBe('rate');
    expect(d.rateMultiplier).toBeGreaterThan(1);
  });

  it('slows down a display that is ahead (positive drift)', () => {
    const d = decideCorrection({ ...base, driftMs: 100 });
    expect(d.mode).toBe('rate');
    expect(d.rateMultiplier).toBeLessThan(1);
  });

  it('scales the nudge with drift and caps it at maxRateAdjust', () => {
    const small = decideCorrection({ ...base, driftMs: -50 }).rateMultiplier - 1;
    const large = decideCorrection({ ...base, driftMs: -190 }).rateMultiplier - 1;
    // Beyond the seek threshold but in cooldown: nudges at maximum strength.
    const capped =
      decideCorrection({ ...base, driftMs: -5000, lastSeekAtMs: 9500 }).rateMultiplier - 1;
    expect(large).toBeGreaterThan(small);
    expect(large).toBeLessThan(DEFAULT_CORRECTION.maxRateAdjust);
    expect(capped).toBeCloseTo(DEFAULT_CORRECTION.maxRateAdjust, 9);
  });

  it('hard-seeks above the seek threshold', () => {
    expect(decideCorrection({ ...base, driftMs: -301 }).mode).toBe('seek');
    expect(decideCorrection({ ...base, driftMs: 1500 }).mode).toBe('seek');
  });

  it('does not hard-seek again during the cooldown, nudges instead', () => {
    const d = decideCorrection({ ...base, driftMs: -1000, lastSeekAtMs: 9000 });
    expect(d.mode).toBe('rate');
    expect(d.rateMultiplier).toBeCloseTo(1 + DEFAULT_CORRECTION.maxRateAdjust);
  });

  it('hard-seeks again after the cooldown', () => {
    const d = decideCorrection({ ...base, driftMs: -1000, lastSeekAtMs: 1000 });
    expect(d.mode).toBe('seek');
  });

  it('suppresses corrections while settling after a new state version', () => {
    const d = decideCorrection({ ...base, driftMs: -2000, settleUntilMs: 10500 });
    expect(d).toEqual({ mode: 'none', rateMultiplier: 1 });
  });

  it('does not nudge the rate while the session is paused', () => {
    expect(decideCorrection({ ...base, driftMs: -100, sessionPlaying: false }).mode).toBe('none');
  });
});
