// Settings: the preferences that already exist in this browser, in one place.
// Appearance (shared with the marketing site's toggle), the canvas toggles
// and dock layout (the same state as the status bar chips and the resizers),
// and the part library the probe fills. Everything here is browser-local and
// takes effect at once; nothing touches the board.
import { useRef, useState } from 'react';
import { FRAME_DEFAULTS } from '../prefs';
import type { FramePrefs } from '../prefs';
import { setThemeChoice, themeChoice } from '../theme';
import type { ThemeChoice } from '../theme';
import { probe, useProbe } from '../canvas/probelink';

const THEMES: Array<{ id: ThemeChoice; label: string }> = [
  { id: 'system', label: 'Match the system' },
  { id: 'day', label: 'Day' },
  { id: 'night', label: 'Night' },
];

function download(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export default function SettingsDialog({ frame, onFrame }: {
  frame: FramePrefs;
  onFrame: (patch: Partial<FramePrefs>) => void;
}) {
  const [theme, setTheme] = useState<ThemeChoice>(themeChoice);
  const parts = useProbe((s) => s.library.entries.length);
  const [confirmClear, setConfirmClear] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const [imported, setImported] = useState<string | null>(null);
  const layoutChanged = frame.leftW !== FRAME_DEFAULTS.leftW || frame.rightW !== FRAME_DEFAULTS.rightW
    || frame.leftRail !== FRAME_DEFAULTS.leftRail || frame.rightRail !== FRAME_DEFAULTS.rightRail;

  return (
    <div className="settings-panel" data-testid="settings">
      <section aria-labelledby="set-look-h">
        <h3 id="set-look-h" className="sim-h">Appearance</h3>
        <div className="settings-choices" role="radiogroup" aria-labelledby="set-look-h">
          {THEMES.map((t) => (
            <label key={t.id} className="settings-choice">
              <input type="radio" name="zs-theme" value={t.id} checked={theme === t.id}
                onChange={() => { setTheme(t.id); setThemeChoice(t.id); }} />
              <span>{t.label}</span>
            </label>
          ))}
        </div>
        <p className="dock-note">The ZapLabs site uses the same choice.</p>
      </section>

      <section aria-labelledby="set-canvas-h">
        <h3 id="set-canvas-h" className="sim-h">Canvas</h3>
        <label className="settings-choice">
          <input type="checkbox" checked={frame.grid} onChange={(e) => onFrame({ grid: e.target.checked })} />
          <span>Show the dot grid</span>
        </label>
        <label className="settings-choice">
          <input type="checkbox" checked={frame.snap} onChange={(e) => onFrame({ snap: e.target.checked })} />
          <span>Snap parts and wires to the grid</span>
        </label>
      </section>

      <section aria-labelledby="set-layout-h">
        <h3 id="set-layout-h" className="sim-h">Layout</h3>
        <div className="settings-row">
          <span>Agent dock {frame.leftRail ? 'collapsed' : `${frame.leftW} px`} · Panels dock {frame.rightRail ? 'collapsed' : `${frame.rightW} px`}</span>
          <button type="button" className="btn btn-ghost btn-sm" disabled={!layoutChanged}
            onClick={() => onFrame({ leftW: FRAME_DEFAULTS.leftW, rightW: FRAME_DEFAULTS.rightW, leftRail: FRAME_DEFAULTS.leftRail, rightRail: FRAME_DEFAULTS.rightRail })}>
            Reset dock sizes
          </button>
        </div>
      </section>

      <section aria-labelledby="set-lib-h">
        <h3 id="set-lib-h" className="sim-h">Part library</h3>
        <div className="settings-row">
          <span data-testid="settings-library">
            {parts === 0
              ? 'No measured parts yet. Record a board with the probe, then save its measurements from the Probe tab.'
              : `${parts} measured part${parts === 1 ? '' : 's'} kept in this browser.`}
          </span>
          <span className="settings-acts">
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => file.current?.click()}>Import…</button>
            <input ref={file} type="file" accept="application/json,.json" hidden data-testid="settings-library-file"
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = '';
                if (!f) return;
                void f.text().then((text) => {
                  const n = probe.importLibrary(text);
                  setImported(n ? `Imported ${n} part${n === 1 ? '' : 's'}.` : 'That file is not a ZapLabs part library.');
                });
              }} />
            {parts > 0 && (
              <button type="button" className="btn btn-ghost btn-sm"
                onClick={() => download('zaplabs-part-library.json', probe.libraryJson())}>Download</button>
            )}
            {parts > 0 && (confirmClear ? (
              <button type="button" className="btn btn-destructive btn-sm"
                onClick={() => { probe.clearLibrary(); setConfirmClear(false); }}>Delete all {parts}</button>
            ) : (
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => setConfirmClear(true)}>Clear…</button>
            ))}
          </span>
        </div>
        {imported && <p className="dock-note" role="status" data-testid="settings-imported">{imported}</p>}
        <p className="dock-note">Boards that already use a library value keep it.</p>
      </section>

      <p className="dock-note">These settings are kept in this browser. They do not change any board.</p>
    </div>
  );
}
