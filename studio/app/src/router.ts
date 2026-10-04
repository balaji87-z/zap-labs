// Tiny history router — the studio SPA needs named routes (dashboard, new,
// workspace, profile), not a library. Re-render on popstate; navigate()
// dispatches a synthetic popstate so views stay in sync.
import { useEffect, useState } from 'react';

export type Route =
  | { name: 'dashboard' }
  | { name: 'new'; prompt: string }
  | { name: 'workspace'; id: string }
  | { name: 'profile'; handle: string }
  | { name: 'unknown' };

export function matchRoute(path: string): Route {
  const p = path.replace(/\/+$/, '') || '/';
  if (p === '/app') return { name: 'dashboard' };
  if (p === '/app/new') {
    const prompt = new URLSearchParams(window.location.search).get('prompt') || '';
    return { name: 'new', prompt };
  }
  const proj = p.match(/^\/app\/p\/([0-9a-fA-F-]{36})$/);
  if (proj) return { name: 'workspace', id: proj[1] };
  const prof = p.match(/^\/app\/u\/([\w.-]{2,32})$/);
  if (prof) return { name: 'profile', handle: prof[1] };
  return { name: 'unknown' };
}

export function usePath(): string {
  const [path, setPath] = useState(() => window.location.pathname);
  useEffect(() => {
    const onPop = () => setPath(window.location.pathname);
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);
  return path;
}

export function navigate(to: string) {
  if (to === window.location.pathname + window.location.search) return;
  window.history.pushState({}, '', to);
  window.dispatchEvent(new PopStateEvent('popstate'));
  window.scrollTo(0, 0);
}
