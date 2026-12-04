import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { SyncConnection } from './connection';

export function useConnection(role: 'controller' | 'display') {
  const conn = useMemo(() => new SyncConnection(role), [role]);
  const snapshot = useSyncExternalStore(conn.subscribe, conn.getSnapshot);
  return { conn, snapshot };
}

/** Re-render on an interval (for clocks / extrapolated positions). */
export function useTicker(intervalMs: number): void {
  const [, setN] = useState(0);
  const inc = useCallback(() => setN((x) => x + 1), []);
  useEffect(() => {
    const id = window.setInterval(inc, intervalMs);
    return () => window.clearInterval(id);
  }, [intervalMs, inc]);
}
