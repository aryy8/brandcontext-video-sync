import type { ConnectionState } from '../lib/connection';

export function ConnectionPill({ state }: { state: ConnectionState }) {
  return (
    <span className={`pill pill-${state}`} data-testid="connection-state">
      <span className="dot" />
      {state}
    </span>
  );
}
