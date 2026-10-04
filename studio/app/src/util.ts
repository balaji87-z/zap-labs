// Small shared helpers for the studio app.

export function relTime(iso: string): string {
  const t = new Date(iso).getTime();
  if (!Number.isFinite(t)) return '';
  const s = Math.max(0, Math.round((Date.now() - t) / 1000));
  if (s < 45) return 'just now';
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return h === 1 ? '1 hour ago' : `${h} hours ago`;
  const d = Math.round(h / 24);
  if (d < 7) return d === 1 ? 'yesterday' : `${d} days ago`;
  return new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

export function modeLabel(mode: string): string {
  return mode === 'ai_assisted' ? 'AI-assisted' : mode === 'hybrid' ? 'Hybrid' : 'Manual';
}

// Derive a tidy project name from a prompt: first ~5 words, title-cased.
export function nameFromPrompt(prompt: string): string {
  const words = prompt.replace(/[^a-zA-Z0-9' ]/g, ' ').trim().split(/\s+/).slice(0, 5);
  const base = words.join(' ') || 'Untitled board';
  return base.charAt(0).toUpperCase() + base.slice(1);
}

// Stable string → int hash (for deterministic placeholder thumbnails).
export function hashString(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}
