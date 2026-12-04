import { useEffect, useMemo, useState } from 'react';
import { ExternalLink, Pause, Play, RotateCcw, SkipForward } from 'lucide-react';
import type { ControllerCommand, DisplayInfo } from '../../../shared/protocol';
import { expectedPosition } from '../../../shared/playback';
import { useConnection, useTicker } from '../lib/hooks';
import { driftLevel, formatDrift, formatTime } from '../lib/format';
import { ConnectionPill } from '../components/StatusPill';
import { NetworkSimPanel } from '../components/NetworkSimPanel';

const STATUS_LABEL: Record<string, string> = {
  loading: 'loading',
  playing: 'playing',
  paused: 'paused',
  buffering: 'buffering',
  ended: 'ended',
  error: 'error',
};

export function ControllerPage() {
  const { conn, snapshot } = useConnection('controller');
  const [displays, setDisplays] = useState<DisplayInfo[]>([]);
  const [scrubMs, setScrubMs] = useState<number | null>(null);
  useTicker(100);

  useEffect(() => {
    document.title = 'Controller - Video Sync';
    return conn.onMessage((msg) => {
      if (msg.type === 'displays') setDisplays(msg.displays);
    });
  }, [conn]);

  const state = snapshot.state;
  const expected = state ? expectedPosition(state, conn.serverNow()) : 0;
  const duration = state?.durationMs ?? null;
  const sliderValue = scrubMs ?? Math.min(expected, duration ?? expected);

  const send = (command: ControllerCommand) => conn.send({ type: 'command', command });

  const openDisplay = () => window.open('/display', '_blank', 'noopener');

  const sortedDisplays = useMemo(
    () => [...displays].sort((a, b) => a.clientId.localeCompare(b.clientId)),
    [displays],
  );

  return (
    <main className="controller">
      <header className="topbar">
        <h1>Controller</h1>
        <div className="topbar-right">
          <span className="mono muted">{snapshot.clientId ?? ''}</span>
          <ConnectionPill state={snapshot.connection} />
        </div>
      </header>

      <section className="panel">
        <div className="panel-head">
          <h2>Session</h2>
          {state && (
            <span className="muted mono">
              v{state.version} | {state.playing ? 'playing' : 'paused'}
            </span>
          )}
        </div>

        <div className="field">
          <label htmlFor="video-select">Video</label>
          <select
            id="video-select"
            data-testid="video-select"
            value={state?.videoId ?? ''}
            disabled={!state}
            onChange={(e) => send({ type: 'select', videoId: e.target.value })}
          >
            {snapshot.videos.map((v) => (
              <option key={v.id} value={v.id}>
                {v.title}
              </option>
            ))}
          </select>
        </div>

        <div className="transport">
          {state?.playing ? (
            <button type="button" className="btn btn-primary" data-testid="pause" onClick={() => send({ type: 'pause' })}>
              <Pause size={16} /> Pause
            </button>
          ) : (
            <button type="button" className="btn btn-primary" data-testid="play" onClick={() => send({ type: 'play' })}>
              <Play size={16} /> Play
            </button>
          )}
          <button type="button" className="btn" data-testid="restart" onClick={() => send({ type: 'restart' })}>
            <RotateCcw size={16} /> Restart
          </button>
          <button type="button" className="btn" onClick={openDisplay}>
            <ExternalLink size={16} /> Open display
          </button>
        </div>

        <div className="seek">
          <div className="seek-times mono">
            <span data-testid="expected-position">{formatTime(expected)}</span>
            <span className="muted">/ {formatTime(duration)}</span>
          </div>
          <input
            type="range"
            min={0}
            max={duration ?? 0}
            step={10}
            value={sliderValue}
            disabled={!state || duration == null}
            data-testid="seek-slider"
            aria-label="Seek position"
            onChange={(e) => setScrubMs(Number(e.target.value))}
            onPointerUp={() => {
              if (scrubMs != null) send({ type: 'seek', positionMs: scrubMs });
              setScrubMs(null);
            }}
            onKeyUp={(e) => {
              if (scrubMs != null && ['ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown'].includes(e.key)) {
                send({ type: 'seek', positionMs: scrubMs });
                setScrubMs(null);
              }
            }}
          />
          <button
            type="button"
            className="btn btn-small"
            disabled={scrubMs == null}
            onClick={() => {
              if (scrubMs != null) send({ type: 'seek', positionMs: scrubMs });
              setScrubMs(null);
            }}
          >
            <SkipForward size={14} /> Seek to {formatTime(scrubMs ?? sliderValue)}
          </button>
        </div>
      </section>

      <section className="panel">
        <div className="panel-head">
          <h2>Displays ({sortedDisplays.length})</h2>
          <span className="muted">Drift = reported position - expected position</span>
        </div>
        <div className="table-wrap">
          <table className="displays" data-testid="displays-table">
            <thead>
              <tr>
                <th>Display</th>
                <th>Connection</th>
                <th>Playback</th>
                <th className="num">Position</th>
                <th className="num">Drift</th>
                <th className="num">Rate</th>
                <th>Correction</th>
                <th className="num">Clock +/-</th>
                <th className="num">Version</th>
              </tr>
            </thead>
            <tbody>
              {sortedDisplays.length === 0 && (
                <tr>
                  <td colSpan={9} className="muted empty">
                    No displays connected. Use "Open display" to add one.
                  </td>
                </tr>
              )}
              {sortedDisplays.map((d) => {
                const r = d.report;
                const level = driftLevel(d.driftMs);
                return (
                  <tr key={d.clientId} data-testid={`display-row-${d.clientId}`}>
                    <td className="mono">{d.clientId}</td>
                    <td>
                      <span className={`pill ${d.stale ? 'pill-disconnected' : 'pill-connected'}`}>
                        <span className="dot" />
                        {d.stale ? 'stale' : 'connected'}
                      </span>
                    </td>
                    <td>{r ? STATUS_LABEL[r.status] ?? r.status : '--'}</td>
                    <td className="num mono">{r ? formatTime(r.positionMs) : '--'}</td>
                    <td className={`num mono drift-${level}`} data-testid="row-drift">
                      {d.driftMs != null ? formatDrift(d.driftMs) : r ? 'syncing' : '--'}
                    </td>
                    <td className="num mono">{r ? `${r.playbackRate.toFixed(3)}x` : '--'}</td>
                    <td>{r ? r.correction : '--'}</td>
                    <td className="num mono">{r ? `${r.clockUncertaintyMs.toFixed(1)} ms` : '--'}</td>
                    <td className="num mono">{r ? `v${r.appliedVersion}` : '--'}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      <NetworkSimPanel
        displays={sortedDisplays}
        onApply={(target, sim) => conn.send({ type: 'set_sim', target, sim })}
      />
    </main>
  );
}
