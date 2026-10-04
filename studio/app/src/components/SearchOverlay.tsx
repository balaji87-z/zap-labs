// Global search overlay (Ctrl/Cmd+K or the header search button). Filters the
// already-loaded project list client-side; Enter opens the first match.
import { useEffect, useRef, useState } from 'react';
import type { Project } from '../api';
import { navigate } from '../router';
import { relTime } from '../util';

interface Props {
  projects: Project[];
  onClose: () => void;
}

export default function SearchOverlay({ projects, onClose }: Props) {
  const [q, setQ] = useState('');
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    input.current?.focus();
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const query = q.trim().toLowerCase();
  const results = query
    ? projects.filter((p) =>
        p.name.toLowerCase().includes(query) || (p.description || '').toLowerCase().includes(query))
    : projects;

  return (
    <div className="search-overlay" role="dialog" aria-modal="true" aria-label="Search projects"
      onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div className="search-panel">
        <div className="searchbox">
          <svg className="icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
            <circle cx="11" cy="11" r="7" /><path d="m21 21-4.3-4.3" />
          </svg>
          <input
            ref={input}
            className="input"
            type="search"
            placeholder="Search boards…"
            aria-label="Search projects"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && results[0]) {
                navigate(`/app/p/${results[0].id}`);
                onClose();
              }
            }}
          />
          <span className="kbd-hint"><kbd>esc</kbd></span>
        </div>
        <ul className="search-results" role="listbox" aria-label="Matches">
          {results.slice(0, 8).map((p) => (
            <li key={p.id}>
              <button type="button" role="option" aria-selected="false" onClick={() => { navigate(`/app/p/${p.id}`); onClose(); }}>
                <span className="sr-name">{p.name}</span>
                <span className="sr-sub mono">{relTime(p.updatedAt)}</span>
              </button>
            </li>
          ))}
          {results.length === 0 && <li className="sr-empty">No boards match “{q}”.</li>}
        </ul>
      </div>
    </div>
  );
}
