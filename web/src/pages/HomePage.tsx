import { Monitor, SlidersHorizontal } from 'lucide-react';

export function HomePage() {
  return (
    <main className="home">
      <h1>Dual-app video sync</h1>
      <p className="muted">
        Open the controller in one tab and two or more displays in separate tabs or windows.
      </p>
      <div className="home-links">
        <a className="card-link" href="/controller" target="_blank" rel="noreferrer">
          <SlidersHorizontal size={20} />
          <span>
            <strong>Controller</strong>
            <small>Pick a video, play, pause, seek, watch drift</small>
          </span>
        </a>
        <a className="card-link" href="/display" target="_blank" rel="noreferrer">
          <Monitor size={20} />
          <span>
            <strong>Display</strong>
            <small>Follows the controller and shows sync diagnostics</small>
          </span>
        </a>
      </div>
    </main>
  );
}
