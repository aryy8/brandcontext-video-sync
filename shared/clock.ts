/**
 * NTP-style clock synchronisation.
 *
 * Each probe: client sends t0 (client clock); server replies with its own
 * time S; client receives at t3 (client clock). Assuming symmetric latency:
 *
 *   rtt    = t3 - t0
 *   offset = S + rtt / 2 - t3       (server clock = client clock + offset)
 *
 * The server processing time is ignored, which is fine for an in-memory
 * reply. Jitter makes individual samples noisy and always biases the RTT
 * upward, so we keep a window of recent samples and use the one with the
 * lowest RTT (the least-delayed, hence least-biased sample).
 */
export interface ClockSample {
  offsetMs: number;
  rttMs: number;
}

export function computeSample(t0: number, serverTime: number, t3: number): ClockSample {
  const rttMs = Math.max(0, t3 - t0);
  const offsetMs = serverTime + rttMs / 2 - t3;
  return { offsetMs, rttMs };
}

export class ClockSync {
  private samples: ClockSample[] = [];

  constructor(private readonly windowSize = 12) {}

  addSample(sample: ClockSample): void {
    this.samples.push(sample);
    if (this.samples.length > this.windowSize) this.samples.shift();
  }

  get best(): ClockSample | null {
    if (this.samples.length === 0) return null;
    return this.samples.reduce((a, b) => (b.rttMs < a.rttMs ? b : a));
  }

  get offsetMs(): number {
    return this.best?.offsetMs ?? 0;
  }

  /** Worst-case error of the offset estimate is about half the best RTT. */
  get uncertaintyMs(): number {
    return (this.best?.rttMs ?? 0) / 2;
  }

  get sampleCount(): number {
    return this.samples.length;
  }

  /** Convert a local (client) timestamp to the estimated server clock. */
  toServerTime(localMs: number): number {
    return localMs + this.offsetMs;
  }

  reset(): void {
    this.samples = [];
  }
}
