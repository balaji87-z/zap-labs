// Client-side dashboard prefs (per user). Star/archive live here for P3 —
// shared/device-synced columns on hardware_projects are deferred until the
// share/lifecycle phase (P6) needs them server-side too.

export interface Prefs {
  star: Record<string, boolean>;
  arch: Record<string, boolean>;
  sort: 'edited' | 'created' | 'name' | 'starred';
  view: 'all' | 'starred';
  type: string;
}

const DEFAULTS: Prefs = { star: {}, arch: {}, sort: 'edited', view: 'all', type: 'all' };

const keyFor = (userId?: string) => `zs-app-prefs:${userId || 'anon'}`;

export function loadPrefs(userId?: string): Prefs {
  try {
    const raw = localStorage.getItem(keyFor(userId));
    const parsed = raw ? JSON.parse(raw) : {};
    return { ...DEFAULTS, ...parsed };
  } catch {
    return { ...DEFAULTS };
  }
}

export function savePrefs(userId: string | undefined, p: Prefs) {
  try {
    localStorage.setItem(keyFor(userId), JSON.stringify(p));
  } catch { /* private mode etc. — prefs are best-effort */ }
}

// Starred templates are global to the browser (not per-user): they mark
// starting points, not user data.
export function loadTplStars(): Record<string, boolean> {
  try {
    return JSON.parse(localStorage.getItem('zs-tpl-stars') || '{}');
  } catch {
    return {};
  }
}

export function saveTplStars(s: Record<string, boolean>) {
  try {
    localStorage.setItem('zs-tpl-stars', JSON.stringify(s));
  } catch { /* best-effort */ }
}

// ── Library panel (P4c) ───────────────────────────────────────────────────
// Starred catalog parts and recently placed ids are browser-local: they mark
// a user's favourites, not shared board data.

export function loadLibStars(): Record<string, boolean> {
  try {
    return JSON.parse(localStorage.getItem('zs-lib-stars') || '{}');
  } catch {
    return {};
  }
}

export function saveLibStars(s: Record<string, boolean>) {
  try {
    localStorage.setItem('zs-lib-stars', JSON.stringify(s));
  } catch { /* best-effort */ }
}

export function loadLibRecent(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem('zs-lib-recent') || '[]');
    return Array.isArray(v) ? v.filter((x) => typeof x === 'string').slice(0, 30) : [];
  } catch {
    return [];
  }
}

export function saveLibRecent(ids: string[]) {
  try {
    localStorage.setItem('zs-lib-recent', JSON.stringify(ids.slice(0, 30)));
  } catch { /* best-effort */ }
}

// ── Editor frame layout (P4a) ─────────────────────────────────────────────
// Dock widths, rail state, focus mode and canvas toggles persist per user.

export interface FramePrefs {
  leftW: number;    // Agent dock, spec range 300–560 (default 360)
  rightW: number;   // Panels dock, spec range 260–480 (default 320)
  leftRail: boolean;
  rightRail: boolean;
  focus: boolean;   // Ctrl+\ — docks hidden, canvas only
  grid: boolean;    // canvas dot grid
  snap: boolean;    // snapping (applies once components land, P4b)
  panel: 'library' | 'objects' | 'checks' | 'layers' | 'probe';  // right-dock tab (P4c/P4d, P7c, P13)
  inspector: boolean;            // Inspector section expanded (P4c)
}

export const FRAME_DEFAULTS: FramePrefs = {
  leftW: 360, rightW: 320, leftRail: false, rightRail: false,
  focus: false, grid: true, snap: true, panel: 'library', inspector: false,
};

export function loadFrame(userId?: string): FramePrefs {
  try {
    const raw = localStorage.getItem(`zs-app-frame:${userId || 'anon'}`);
    return { ...FRAME_DEFAULTS, ...(raw ? JSON.parse(raw) : {}) };
  } catch {
    return { ...FRAME_DEFAULTS };
  }
}

export function saveFrame(userId: string | undefined, f: FramePrefs) {
  try {
    localStorage.setItem(`zs-app-frame:${userId || 'anon'}`, JSON.stringify(f));
  } catch { /* best-effort */ }
}
