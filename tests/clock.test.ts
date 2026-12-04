import { describe, expect, it } from 'vitest';
import { ClockSync, computeSample } from '../shared/clock';

describe('computeSample', () => {
  it('recovers the offset on a symmetric link', () => {
    // client clock is 1000 ms behind server; one-way delay 50 ms
    const offset = 1000;
    const t0 = 5000;
    const serverRecv = t0 + offset + 50;
    const t3 = 5000 + 100; // 50 ms each way
    const s = computeSample(t0, serverRecv, t3);
    expect(s.rttMs).toBe(100);
    expect(s.offsetMs).toBe(offset);
  });
});

describe('ClockSync', () => {
  it('uses the lowest-RTT sample, which is the least biased by jitter', () => {
    const clock = new ClockSync();
    clock.addSample({ offsetMs: 130, rttMs: 400 }); // delayed sample, biased
    clock.addSample({ offsetMs: 100, rttMs: 20 }); // clean sample
    clock.addSample({ offsetMs: 90, rttMs: 250 });
    expect(clock.offsetMs).toBe(100);
    expect(clock.uncertaintyMs).toBe(10);
  });

  it('keeps only the most recent window of samples', () => {
    const clock = new ClockSync(2);
    clock.addSample({ offsetMs: 1, rttMs: 1 });
    clock.addSample({ offsetMs: 2, rttMs: 50 });
    clock.addSample({ offsetMs: 3, rttMs: 60 });
    expect(clock.sampleCount).toBe(2);
    expect(clock.offsetMs).toBe(2);
  });

  it('returns 0 offset before any sample', () => {
    expect(new ClockSync().offsetMs).toBe(0);
  });
});
