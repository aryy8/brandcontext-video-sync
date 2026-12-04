import { useState } from 'react';
import { Wifi, WifiOff } from 'lucide-react';
import type { DisplayInfo, NetworkSim } from '../../../shared/protocol';

interface Props {
  displays: DisplayInfo[];
  onApply: (target: string, sim: NetworkSim) => void;
}

const PRESETS: { label: string; sim: NetworkSim }[] = [
  { label: 'Off', sim: { enabled: false, latencyMs: 0, jitterMs: 0, dropRate: 0 } },
  { label: 'Slow (200 ms)', sim: { enabled: true, latencyMs: 200, jitterMs: 0, dropRate: 0 } },
  { label: 'Jittery (100 + 0-300 ms)', sim: { enabled: true, latencyMs: 100, jitterMs: 300, dropRate: 0 } },
  { label: 'Lossy (20% drop)', sim: { enabled: true, latencyMs: 50, jitterMs: 100, dropRate: 0.2 } },
];

/**
 * Debug tool: adds artificial latency, jitter and packet loss to the link of
 * one display (or all). Applied on the server in both directions.
 */
export function NetworkSimPanel({ displays, onApply }: Props) {
  const [target, setTarget] = useState('all');
  const [latencyMs, setLatencyMs] = useState(200);
  const [jitterMs, setJitterMs] = useState(100);
  const [dropPct, setDropPct] = useState(0);

  const apply = (sim: NetworkSim) => onApply(target, sim);

  return (
    <section className="panel">
      <div className="panel-head">
        <h2>Network simulation</h2>
        <span className="muted">Debug only: impairs the WebSocket link on the server</span>
      </div>
      <div className="sim-grid">
        <div className="field">
          <label htmlFor="sim-target">Target</label>
          <select id="sim-target" value={target} onChange={(e) => setTarget(e.target.value)}>
            <option value="all">All clients</option>
            {displays.map((d) => (
              <option key={d.clientId} value={d.clientId}>
                {d.clientId}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor="sim-latency">Latency (ms)</label>
          <input id="sim-latency" type="number" min={0} max={5000} value={latencyMs} onChange={(e) => setLatencyMs(Number(e.target.value))} />
        </div>
        <div className="field">
          <label htmlFor="sim-jitter">Jitter (ms)</label>
          <input id="sim-jitter" type="number" min={0} max={5000} value={jitterMs} onChange={(e) => setJitterMs(Number(e.target.value))} />
        </div>
        <div className="field">
          <label htmlFor="sim-drop">Drop (%)</label>
          <input id="sim-drop" type="number" min={0} max={100} value={dropPct} onChange={(e) => setDropPct(Number(e.target.value))} />
        </div>
      </div>
      <div className="transport">
        <button
          type="button"
          className="btn btn-primary"
          data-testid="sim-apply"
          onClick={() => apply({ enabled: true, latencyMs, jitterMs, dropRate: dropPct / 100 })}
        >
          <WifiOff size={16} /> Apply impairment
        </button>
        {PRESETS.map((p) => (
          <button key={p.label} type="button" className="btn" onClick={() => apply(p.sim)}>
            {p.label === 'Off' && <Wifi size={16} />}
            {p.label}
          </button>
        ))}
      </div>
      {displays.some((d) => d.sim.enabled) && (
        <ul className="sim-active">
          {displays
            .filter((d) => d.sim.enabled)
            .map((d) => (
              <li key={d.clientId} className="mono">
                {d.clientId}: {d.sim.latencyMs} ms latency, +0-{d.sim.jitterMs} ms jitter,{' '}
                {(d.sim.dropRate * 100).toFixed(0)}% drop
              </li>
            ))}
        </ul>
      )}
    </section>
  );
}
