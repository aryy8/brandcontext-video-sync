export function formatTime(ms: number | null | undefined): string {
  if (ms == null || !Number.isFinite(ms)) return '--:--.---';
  const sign = ms < 0 ? '-' : '';
  const abs = Math.abs(ms);
  const m = Math.floor(abs / 60000);
  const s = Math.floor((abs % 60000) / 1000);
  const frac = Math.floor(abs % 1000);
  return `${sign}${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(frac).padStart(3, '0')}`;
}

export function formatDrift(ms: number | null | undefined): string {
  if (ms == null || !Number.isFinite(ms)) return '--';
  const r = Math.round(ms);
  return `${r > 0 ? '+' : ''}${r} ms`;
}

export function driftLevel(ms: number | null | undefined): 'ok' | 'warn' | 'bad' | 'none' {
  if (ms == null || !Number.isFinite(ms)) return 'none';
  const a = Math.abs(ms);
  if (a <= 20) return 'ok';
  if (a <= 200) return 'warn';
  return 'bad';
}
