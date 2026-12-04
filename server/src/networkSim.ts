import type { NetworkSim } from '../../shared/protocol';

export const NO_SIM: NetworkSim = { enabled: false, latencyMs: 0, jitterMs: 0, dropRate: 0 };

export function sanitizeSim(sim: Partial<NetworkSim> | undefined): NetworkSim {
  const num = (v: unknown, max: number) =>
    typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(0, v)) : 0;
  return {
    enabled: Boolean(sim?.enabled),
    latencyMs: num(sim?.latencyMs, 5000),
    jitterMs: num(sim?.jitterMs, 5000),
    dropRate: num(sim?.dropRate, 1),
  };
}

/**
 * Delivers `deliver` after a simulated delay, or drops it.
 * Returns true if the message was scheduled, false if dropped.
 * Ordering is intentionally not preserved when jitter is non-zero, which is
 * how we exercise the clients' stale-version handling.
 */
export function simulateNetwork(
  sim: NetworkSim,
  deliver: () => void,
  random: () => number = Math.random,
): boolean {
  if (!sim.enabled) {
    deliver();
    return true;
  }
  if (random() < sim.dropRate) return false;
  const delay = sim.latencyMs + random() * sim.jitterMs;
  if (delay <= 0) deliver();
  else setTimeout(deliver, delay);
  return true;
}
