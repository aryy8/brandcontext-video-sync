import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Timer, Volume2, VolumeX } from 'lucide-react';
import { DisplayEngine } from '../lib/displayEngine';
import type { SyncConnection } from '../lib/connection';
import { useConnection, useTicker } from '../lib/hooks';
import { driftLevel, formatDrift, formatTime } from '../lib/format';
import { ConnectionPill } from '../components/StatusPill';

export function DisplayPage() {
  const { conn, snapshot } = useConnection('display');
  const videoRef = useRef<HTMLVideoElement>(null);
  const [engine, setEngine] = useState<DisplayEngine | null>(null);
  useTicker(100);

  useEffect(() => {
    if (!videoRef.current) return;
    const e = new DisplayEngine(videoRef.current, conn);
    e.start();
    setEngine(e);
    // Exposed for debugging from the browser console: __displayEngine.simulateStall(1500)
    const w = window as unknown as { __displayEngine?: DisplayEngine; __syncConnection?: SyncConnection };
    w.__displayEngine = e;
    w.__syncConnection = conn;
    return () => e.stop();
  }, [conn]);

  const debug = useSyncExternalStore(
    engine?.subscribe ?? (() => () => undefined),
    engine?.getDebug ?? (() => null),
  );

  useEffect(() => {
    document.title = snapshot.clientId ? `${snapshot.clientId} - Display` : 'Display';
  }, [snapshot.clientId]);

  const level = driftLevel(debug?.driftMs);

  return (
    <main className="display">
      <div className="stage">
        <video ref={videoRef} className="video" data-testid="display-video" />
        {snapshot.state && !snapshot.state.playing && (
          <div className="stage-badge">{snapshot.state.anchorPositionMs === 0 ? 'Ready' : 'Paused'}</div>
        )}
      </div>
      <section className="debug" aria-label="Display diagnostics">
        <div className="debug-item">
          <span className="label">Client ID</span>
          <span className="value mono" data-testid="client-id">{snapshot.clientId ?? '--'}</span>
        </div>
        <div className="debug-item">
          <span className="label">Connection</span>
          <ConnectionPill state={snapshot.connection} />
        </div>
        <div className="debug-item">
          <span className="label">Playback</span>
          <span className="value" data-testid="display-status">{debug?.status ?? '--'}</span>
        </div>
        <div className="debug-item">
          <span className="label">Local position</span>
          <span className="value mono" data-testid="local-position">{formatTime(debug?.positionMs)}</span>
        </div>
        <div className="debug-item">
          <span className="label">Expected</span>
          <span className="value mono">{formatTime(debug?.expectedMs)}</span>
        </div>
        <div className="debug-item">
          <span className="label">Drift</span>
          <span className={`value mono drift-${level}`} data-testid="display-drift">
            {formatDrift(debug?.driftMs)}
          </span>
        </div>
        <div className="debug-item">
          <span className="label">Correction</span>
          <span className="value" data-testid="correction-mode">
            {debug?.correction === 'rate'
              ? `rate ${debug.effectiveRate.toFixed(3)}x`
              : debug?.correction ?? '--'}
          </span>
        </div>
        <div className="debug-item">
          <span className="label">State version</span>
          <span className="value mono">{snapshot.state ? `v${snapshot.state.version}` : '--'}</span>
        </div>
        <div className="debug-item">
          <span className="label">Clock offset / +/-</span>
          <span className="value mono">
            {snapshot.clockOffsetMs.toFixed(1)} / {snapshot.clockUncertaintyMs.toFixed(1)} ms
          </span>
        </div>
        <div className="debug-item">
          <span className="label">Network sim</span>
          <span className="value">
            {snapshot.sim?.enabled
              ? `${snapshot.sim.latencyMs} ms +${snapshot.sim.jitterMs} jitter, ${(snapshot.sim.dropRate * 100).toFixed(0)}% drop`
              : 'off'}
          </span>
        </div>
        <div className="debug-item debug-actions">
          <button
            type="button"
            className="btn btn-small"
            data-testid="stall-1s"
            onClick={() => {
              const stall = Number(new URLSearchParams(location.search).get('stall'));
              engine?.simulateStall(Number.isFinite(stall) && stall > 0 ? stall : 1000);
            }}
            title="Freeze this display for 1 second to test drift correction"
          >
            <Timer size={14} /> Simulate stall
          </button>
          <button
            type="button"
            className="btn btn-small"
            onClick={() => (debug?.muted ? engine?.unlockAudio() : engine?.setMuted(true))}
          >
            {debug?.muted ? <VolumeX size={14} /> : <Volume2 size={14} />}
            {debug?.muted ? 'Unmute' : 'Mute'}
          </button>
        </div>
      </section>
      {debug?.autoplayBlocked && (
        <p className="notice">Autoplay was blocked by the browser. Press Unmute to start playback.</p>
      )}
    </main>
  );
}
