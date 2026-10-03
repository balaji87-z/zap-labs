import { useEffect, useState } from 'react';

/**
 * P0 app-shell skeleton — proves host routing, the built bundle, fonts and the
 * same-origin API from the studio host. P3 replaces this with the real
 * dashboard; P4 brings the editor workspace frame (spec §10.1).
 */

type Health = { ok?: boolean; configured?: boolean; uptime?: number } | null;

function HealthPill() {
  const [health, setHealth] = useState<Health>(null);
  const [state, setState] = useState<'pending' | 'ok' | 'err'>('pending');
  useEffect(() => {
    let alive = true;
    fetch('/api/healthz')
      .then((r) => r.json())
      .then((h) => { if (alive) { setHealth(h); setState('ok'); } })
      .catch(() => { if (alive) setState('err'); });
    return () => { alive = false; };
  }, []);
  const label = state === 'ok'
    ? `platform link ok · uptime ${Math.floor(health?.uptime ?? 0)}s`
    : state === 'err' ? 'platform link failed' : 'linking…';
  const dotColor = state === 'ok' ? '#2B7A4B' : state === 'err' ? '#B3261E' : '#C9BDAE';
  return (
    <span className="health-pill">
      <span style={{ width: 8, height: 8, borderRadius: 4, background: dotColor, display: 'inline-block' }} />
      <span className="mono">{label} · {window.location.hostname}</span>
    </span>
  );
}

export default function App() {
  return (
    <div className="shell">
      {/* Top bar (48px) — spec §10.2 */}
      <header className="topbar">
        <div className="topbar-left">
          {/* Warm Studio wordmark mark */}
          <svg width="24" height="24" viewBox="0 0 100 100" aria-hidden="true">
            <rect x="4" y="4" width="92" height="92" rx="22" fill="#C2410C" />
            <path d="M30 30 h40 l-26 40 h26" fill="none" stroke="#FBF7F2" strokeWidth="10"
              strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          <span className="wordmark">ZapLabs Studio</span>
          <span className="chip mono">untitled.kicad</span>
        </div>
        <nav className="tabs" aria-label="Editor views">
          <button className="tab tab-active" type="button" aria-selected="true" disabled>Schematic</button>
          <button className="tab" type="button" aria-selected="false" disabled title="Ships in P7">PCB</button>
          <button className="tab" type="button" aria-selected="false" disabled title="Ships in P7">3D</button>
        </nav>
        <div className="topbar-right">
          <span className="chip chip-agent mono">agent · idle</span>
          <button className="btn" type="button" disabled title="Sharing ships in P6">Share</button>
        </div>
      </header>

      {/* Workspace frame — spec §10.1 */}
      <div className="workspace">
        <aside className="dock dock-left" aria-label="Agent dock">
          <h2 className="dock-title">Agent</h2>
          <p className="dock-note">
            The agent dock lands in P4d — prompt, plan, steer, approve. Scripted first
            behind the existing AI seam, real model later.
          </p>
        </aside>

        <main className="canvas-area" aria-label="Schematic canvas placeholder">
          <div className="canvas-inner">
            <svg width="72" height="72" viewBox="0 0 100 100" aria-hidden="true" className="canvas-mark">
              <rect x="4" y="4" width="92" height="92" rx="22" fill="none" stroke="#C9BDAE" strokeWidth="3"/>
              <path d="M30 30 h40 l-26 40 h26" fill="none" stroke="#C2410C" strokeWidth="8"
                strokeLinecap="round" strokeLinejoin="round" />
            </svg>
            <h1>Studio workspace</h1>
            <p>P3 wires the dashboard & launcher. P4 brings the canvas, tools, and panels.</p>
            <HealthPill />
          </div>
        </main>

        <aside className="dock dock-right" aria-label="Library and inspector">
          <h2 className="dock-title">Library / Inspector</h2>
          <p className="dock-note">
            Library, Objects tree and Inspector land in P4c.
          </p>
        </aside>
      </div>

      {/* Status bar (28px) — spec §10.4 */}
      <footer className="statusbar">
        <span className="mono">0.000, 0.000 mm</span>
        <span className="mono">mm</span>
        <span className="mono">F.Cu</span>
        <span className="mono">grid 1.27mm</span>
        <span className="mono">DRC off</span>
        <span className="spacer" />
        <span className="mono">scaffold · P0</span>
      </footer>
    </div>
  );
}
