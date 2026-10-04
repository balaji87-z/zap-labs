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
