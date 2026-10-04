// Objects panel (spec §10.5): searchable, type-filtered tree of everything on
// the board — 28 px rows with type icon, name/designator and trailing
// error/lock/hidden status controls, two-way selection sync with the canvas
// (via selectbus), per-node visibility + lock toggles, full keyboard nav
// (Up/Down move, Left/Right collapse/expand, Enter focuses the Inspector,
// F2 renames, Delete removes, H hides, L locks) and windowed rendering once a
// board grows past a screenful (virtualized per spec).
import { useEffect, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent as RKeyboardEvent } from 'react';
import { listComments, listComps, listNets, listTexts, listWires, refdesMap } from '../canvas/model';
import type { CComp, CNet, CText, CWire, Design } from '../canvas/model';
import { deleteObjects } from './ops';

type GroupKey = 'parts' | 'nets' | 'traces' | 'vias' | 'modules' | 'text';

const ROW_H = 28;
const VIRT_AT = 150;   // virtualize once the flat list outgrows a board

const GROUPS: Array<{ key: GroupKey; label: string }> = [
  { key: 'parts', label: 'Parts' },
  { key: 'nets', label: 'Nets' },
  { key: 'traces', label: 'Traces' },
  { key: 'vias', label: 'Vias' },
  { key: 'modules', label: 'Modules' },
  { key: 'text', label: 'Text' },
];

interface Row {
  key: string;
  id: string;
  group: GroupKey;
  primary: string;
  secondary?: string;
  hidden?: boolean;
  locked?: boolean;
  error?: boolean;
  rename?: boolean;      // F2-supported kinds
}

type Flat =
  | { type: 'group'; key: string; group: GroupKey; count: number }
  | { type: 'row'; key: string; row: Row; level: number };

const Ico = ({ d }: { d: string }) => (
  <svg className="obj-ico" width="14" height="14" viewBox="0 0 24 24" fill="none"
    stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d={d} />
  </svg>
);
const P_ICO = 'M9 3v3M15 3v3M9 18v3M15 18v3M3 9h3M3 15h3M18 9h3M18 15h3M7 7h10v10H7z';
const NET_ICO = 'M2 12h4l3-6 4 12 3-6h6';
const TRACE_ICO = 'M3 18l6-6 6 6 6-12';
const VIA_ICO = 'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM12 2v4M12 18v4';
const MOD_ICO = 'M4 5h7v7H4zM13 12h7v7h-7zM11 8.5h2M16.5 12v-2';
const TEXT_ICO = 'M5 6h14M12 6v12M9 18h6';
const EYE = 'M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6-10-6-10-6zM12 9.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5z';
const EYE_OFF = 'M4 4l16 16M10.6 6.2A9.9 9.9 0 0 1 12 6c6.5 0 10 6 10 6a17 17 0 0 1-3.2 3.8M6.5 8.2C3.9 9.8 2 12 2 12s3.5 6 10 6c1.4 0 2.6-.3 3.7-.7';
const LOCK = 'M6 11h12v9H6zM8.5 11V7.5a3.5 3.5 0 0 1 7 0V11';
const UNLOCK = 'M6 11h12v9H6zM8.5 11V7.5a3.5 3.5 0 0 1 6.9-.8';
const icoOf = (g: GroupKey) =>
  g === 'parts' ? P_ICO : g === 'nets' ? NET_ICO : g === 'traces' ? TRACE_ICO
    : g === 'vias' ? VIA_ICO : g === 'modules' ? MOD_ICO : TEXT_ICO;

const trunc = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

interface Props {
  design: Design | undefined;
  sel: string[];
  readOnly: boolean;
  onSelect: (ids: string[], focus?: boolean) => void;
  onChange: (next: Design) => void;
}

export default function ObjectsTree({ design, sel, readOnly, onSelect, onChange }: Props) {
  const [query, setQuery] = useState('');
  const [typeFilter, setTypeFilter] = useState<GroupKey | 'all'>('all');
  const [collapsed, setCollapsed] = useState<Set<GroupKey>>(new Set());
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const [editing, setEditing] = useState<{ key: string; value: string } | null>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewH, setViewH] = useState(420);
  const scrollRef = useRef<HTMLDivElement>(null);
  const lastKeyRef = useRef<string | null>(null);   // shift-range anchor
  const treeRef = useRef<HTMLDivElement>(null);

  const comps = useMemo(() => listComps(design), [design]);
  const nets = useMemo(() => listNets(design), [design]);
  const wires = useMemo(() => listWires(design), [design]);
  const texts = useMemo(() => listTexts(design), [design]);
  const comments = useMemo(() => listComments(design), [design]);
  const refdes = useMemo(() => refdesMap(comps), [design]); // eslint-disable-line react-hooks/exhaustive-deps
  const issueIds = useMemo(() => {
    const raw = (design as any)?.meta?.issues;
    return new Set<string>(Array.isArray(raw) ? raw.map((i: any) => i?.objectId).filter(Boolean) : []);
  }, [design]);

  // ── Row model ───────────────────────────────────────────────────────────
  const rowsByGroup = useMemo(() => {
    const out = new Map<GroupKey, Row[]>();
    const parts = comps.filter((c) => c.type !== 'module').map((c): Row => ({
      key: `parts:${c.id}`, id: c.id, group: 'parts',
      primary: refdes.get(c.id) || c.name,
      secondary: c.name,
      hidden: c.hidden, locked: c.locked, error: issueIds.has(c.id), rename: true,
    }));
    const modules = comps.filter((c) => c.type === 'module').map((c): Row => ({
      key: `modules:${c.id}`, id: c.id, group: 'modules',
      primary: refdes.get(c.id) || c.name, secondary: c.name,
      hidden: c.hidden, locked: c.locked, error: issueIds.has(c.id), rename: true,
    }));
    const netRows = nets.map((n): Row => ({
      key: `nets:${n.id}`, id: n.id, group: 'nets',
      primary: n.name, secondary: `${n.connections.length} pin${n.connections.length === 1 ? '' : 's'}`,
      hidden: n.hidden, error: issueIds.has(n.id), rename: true,
    }));
    const traceRows = wires.map((w, i): Row => ({
      key: `traces:${w.id}`, id: w.id, group: 'traces',
      primary: `Trace ${i + 1}`, secondary: `${Math.max(1, Math.round(w.points.length / 2))} pts`,
      hidden: w.hidden, error: issueIds.has(w.id),
    }));
    const textRows = [
      ...texts.map((t): Row => ({
        key: `text:${t.id}`, id: t.id, group: 'text',
        primary: trunc(t.text || 'Text', 24), hidden: t.hidden, rename: true,
      })),
      ...comments.map((c): Row => ({
        key: `text:${c.id}`, id: c.id, group: 'text',
        primary: trunc(c.text || 'Comment', 24), hidden: (c as any).hidden, rename: true,
      })),
    ];
    out.set('parts', parts);
    out.set('nets', netRows);
    out.set('traces', traceRows);
    out.set('vias', []);
    out.set('modules', modules);
    out.set('text', textRows);
    return out;
  }, [comps, nets, wires, texts, comments, refdes, issueIds]);

  // ── Filtering → flat list (groups + rows) ───────────────────────────────
  const flat = useMemo<Flat[]>(() => {
    const q = query.trim().toLowerCase();
    const out: Flat[] = [];
    for (const g of GROUPS) {
      if (typeFilter !== 'all' && typeFilter !== g.key) continue;
      const rows = rowsByGroup.get(g.key) || [];
      const shown = q
        ? rows.filter((r) => `${r.primary} ${r.secondary || ''} ${g.label}`.toLowerCase().includes(q))
        : rows;
      if (q && shown.length === 0) continue;
      out.push({ type: 'group', key: `g:${g.key}`, group: g.key, count: rows.length });
      if (!collapsed.has(g.key)) for (const row of shown) out.push({ type: 'row', key: row.key, row, level: 2 });
    }
    return out;
  }, [rowsByGroup, query, typeFilter, collapsed]);

  // ── Selection sync helpers ──────────────────────────────────────────────
  const selSet = useMemo(() => new Set(sel), [sel]);
  const rowByKey = useMemo(() => {
    const m = new Map<string, Row>();
    for (const rows of rowsByGroup.values()) for (const r of rows) m.set(r.key, r);
    return m;
  }, [rowsByGroup]);

  // Keep the canvas-selected row in view (both directions of the sync).
  useEffect(() => {
    if (!sel.length) return;
    const id = requestAnimationFrame(() => {
      const idx = flat.findIndex((f) => f.type === 'row' && selSet.has(f.row.id));
      if (idx < 0) return;
      const el = treeRef.current?.querySelector(`[data-idx="${idx}"]`) as HTMLElement | null;
      el?.scrollIntoView({ block: 'nearest' });
    });
    return () => cancelAnimationFrame(id);
  }, [sel, flat, selSet]);

  // Active row follows the selection when it arrives from the canvas.
  useEffect(() => {
    if (!sel.length) return;
    const idx = flat.findIndex((f) => f.type === 'row' && selSet.has(f.row.id));
    if (idx >= 0) setActiveKey(flat[idx].key);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sel]);

  const selectRow = (row: Row, e: { shiftKey: boolean; metaKey?: boolean; ctrlKey?: boolean }) => {
    if (e.shiftKey && lastKeyRef.current) {
      const a = flat.findIndex((f) => f.key === lastKeyRef.current);
      const b = flat.findIndex((f) => f.key === row.key);
      if (a >= 0 && b >= 0) {
        const [lo, hi] = a < b ? [a, b] : [b, a];
        const ids: string[] = [];
        for (let i = lo; i <= hi; i++) {
          const f = flat[i];
          if (f.type === 'row') ids.push(f.row.id);
        }
        onSelect(ids);
        return;
      }
    }
    if (e.metaKey || e.ctrlKey) {
      const next = selSet.has(row.id) ? sel.filter((x) => x !== row.id) : [...sel, row.id];
      onSelect(next);
      lastKeyRef.current = row.key;
      return;
    }
    onSelect([row.id]);
    lastKeyRef.current = row.key;
  };

  // ── Mutations (visibility / lock / rename / delete) ─────────────────────
  const patchIn = <T extends { id: string }>(list: T[], id: string, patch: Partial<T>): T[] =>
    list.map((x) => (x.id === id ? { ...x, ...patch } : x));

  const toggleVis = (row: Row) => {
    if (readOnly) return;
    const cur = !row.hidden;
    if (row.group === 'parts' || row.group === 'modules') {
      onChange({ ...design, components: patchIn<CComp>(comps, row.id, { hidden: cur }) });
    } else if (row.group === 'nets') {
      onChange({ ...design, nets: patchIn<CNet>(nets, row.id, { hidden: cur }) });
    } else if (row.group === 'traces') {
      onChange({ ...design, wires: patchIn<CWire>(wires, row.id, { hidden: cur }) });
    } else {
      const t = texts.find((x) => x.id === row.id);
      if (t) onChange({ ...design, texts: patchIn<CText>(texts, row.id, { hidden: cur }) });
      else {
        const c = comments.find((x) => x.id === row.id);
        if (c) onChange({ ...design, comments: comments.map((x) => (x.id === row.id ? { ...x, hidden: cur } as any : x)) });
      }
    }
  };

  const toggleLock = (row: Row) => {
    if (readOnly) return;
    const cur = !comps.find((c) => c.id === row.id)?.locked;
    onChange({ ...design, components: patchIn<CComp>(comps, row.id, { locked: cur }) });
  };

  const commitRename = () => {
    if (!editing) return;
    const row = rowByKey.get(editing.key);
    const value = editing.value;
    setEditing(null);
    if (!row || readOnly) return;
    if (row.group === 'parts' || row.group === 'modules') {
      onChange({ ...design, components: comps.map((c) => (c.id === row.id ? { ...c, name: value } : c)) });
    } else if (row.group === 'nets') {
      onChange({ ...design, nets: nets.map((n) => (n.id === row.id ? { ...n, name: value } : n)) });
    } else if (row.group === 'text') {
      const t = texts.find((x) => x.id === row.id);
      if (t) onChange({ ...design, texts: texts.map((x) => (x.id === row.id ? { ...x, text: value } : x)) });
      else onChange({ ...design, comments: comments.map((x) => (x.id === row.id ? { ...x, text: value } : x)) });
    }
  };

  const deleteRows = (keys: string[]) => {
    if (readOnly || !design) return;
    const rows = keys.map((k) => rowByKey.get(k)).filter(Boolean) as Row[];
    if (!rows.length) return;
    onChange(deleteObjects(design, rows.map((r) => r.id)));
    onSelect([]);
    setActiveKey(null);
  };

  // ── Keyboard (tree container holds focus; rows use aria-activedescendant) ─
  const onKey = (e: RKeyboardEvent<HTMLDivElement>) => {
    // Own the handled keys so a canvas-hovering pointer can't double-handle
    // them at the window level (arrows would nudge parts mid-navigation).
    if (['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight', 'Enter', 'F2', 'Delete', 'h', 'l', ' '].includes(e.key)) {
      e.stopPropagation();
    }
    const idx = flat.findIndex((f) => f.key === activeKey);
    const move = (to: number) => {
      const f = flat[Math.max(0, Math.min(flat.length - 1, to))];
      if (!f) return;
      e.preventDefault();
      setActiveKey(f.key);
      if (f.type === 'row') onSelect([f.row.id]);
      const el = treeRef.current?.querySelector(`[data-idx="${Math.max(0, Math.min(flat.length - 1, to))}"]`) as HTMLElement | null;
      el?.scrollIntoView({ block: 'nearest' });
    };
    if (e.key === 'ArrowDown') { move(idx < 0 ? 0 : idx + 1); return; }
    if (e.key === 'ArrowUp') { move(idx < 0 ? flat.length - 1 : idx - 1); return; }
    const cur = idx >= 0 ? flat[idx] : null;
    if (e.key === 'ArrowRight') {
      e.preventDefault();
      if (cur?.type === 'group') setCollapsed((s) => { const n = new Set(s); n.delete(cur.group); return n; });
      return;
    }
    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      if (cur?.type === 'group') setCollapsed((s) => new Set(s).add(cur.group));
      else if (cur?.type === 'row') {
        const gi = flat.findIndex((f) => f.type === 'group' && f.group === cur.row.group);
        if (gi >= 0) move(gi);
      }
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      if (cur?.type === 'group') {
        setCollapsed((s) => { const n = new Set(s); if (n.has(cur.group)) n.delete(cur.group); else n.add(cur.group); return n; });
      } else if (cur?.type === 'row') {
        onSelect(selSet.has(cur.row.id) ? [...sel] : [cur.row.id], true);  // focus → Inspector opens
      }
      return;
    }
    if (e.key === 'F2') {
      e.preventDefault();
      if (readOnly || cur?.type !== 'row' || !cur.row.rename) return;
      // Parts/nets/texts rename their name field — which row shows as
      // secondary for parts (designator is primary) and primary elsewhere.
      const start = (cur.row.group === 'parts' || cur.row.group === 'modules')
        ? (cur.row.secondary ?? cur.row.primary)
        : cur.row.primary;
      setEditing({ key: cur.row.key, value: start });
      return;
    }
    if (e.key === 'Delete') {
      e.preventDefault();
      const keys = sel.length
        ? flat.filter((f) => f.type === 'row' && selSet.has(f.row.id)).map((f) => (f as any).row.key as string)
        : cur?.type === 'row' ? [cur.row.key] : [];
      deleteRows(keys);
      return;
    }
    if (e.key === 'h' || e.key === 'l') {
      if (readOnly || cur?.type !== 'row') return;
      e.preventDefault();
      if (e.key === 'h') toggleVis(cur.row);
      else if (cur.row.group === 'parts' || cur.row.group === 'modules') toggleLock(cur.row);
      return;
    }
    if (e.key === ' ') {
      e.preventDefault();
      if (cur?.type === 'row') selectRow(cur.row, e);
      return;
    }
  };

  // ── Virtualization window ───────────────────────────────────────────────
  const virt = flat.length > VIRT_AT;
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setViewH(el.clientHeight));
    ro.observe(el);
    setViewH(el.clientHeight);
    return () => ro.disconnect();
  }, []);
  const start = virt ? Math.max(0, Math.floor(scrollTop / ROW_H) - 6) : 0;
  const end = virt ? Math.min(flat.length, Math.ceil((scrollTop + viewH) / ROW_H) + 6) : flat.length;
  const windowRows = flat.slice(start, end);

  const counts = GROUPS.map((g) => `${g.label} ${rowsByGroup.get(g.key)?.length ?? 0}`).join(', ');

  return (
    <div className="obj">
      <div className="obj-toolbar">
        <label className="obj-search">
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
            <circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" />
          </svg>
          <input
            className="input obj-search-input"
            type="search"
            value={query}
            placeholder="Search objects…"
            aria-label="Search objects"
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
        <div className="obj-filters" role="group" aria-label="Filter by type">
          <button type="button" className="chip" aria-pressed={typeFilter === 'all'}
            onClick={() => setTypeFilter('all')}>All</button>
          {GROUPS.map((g) => (
            <button key={g.key} type="button" className="chip" aria-pressed={typeFilter === g.key}
              title={`Only ${g.label.toLowerCase()}`}
              onClick={() => setTypeFilter((f) => (f === g.key ? 'all' : g.key))}>{g.label}</button>
          ))}
        </div>
      </div>

      <div
        className="obj-scroll"
        ref={scrollRef}
        data-virt={virt ? 'on' : 'off'}
        onScroll={(e) => setScrollTop((e.target as HTMLDivElement).scrollTop)}
      >
        <div
          className="obj-tree"
          role="tree"
          aria-label="Board objects"
          aria-multiselectable="true"
          aria-activedescendant={activeKey ? `obj-${flat.findIndex((f) => f.key === activeKey)}` : undefined}
          tabIndex={0}
          ref={treeRef}
          onKeyDown={onKey}
        >
          <p className="sr-only">{`Board objects: ${counts}. Arrow keys move, Enter focuses the Inspector, F2 renames, Delete removes, H hides, L locks.`}</p>
          {start > 0 && <div className="obj-spacer" style={{ height: start * ROW_H }} aria-hidden="true" />}
          {windowRows.map((f, wi) => {
            const idx = start + wi;
            if (f.type === 'group') {
              const isCollapsed = collapsed.has(f.group);
              return (
                <div
                  key={f.key}
                  id={`obj-${idx}`}
                  data-idx={idx}
                  className={`obj-group${activeKey === f.key ? ' active' : ''}`}
                  role="treeitem"
                  aria-level={1}
                  aria-expanded={!isCollapsed}
                  aria-label={`${f.group === 'traces' ? 'Traces' : f.group} group, ${f.count} items`}
                  onClick={() => setCollapsed((s) => { const n = new Set(s); if (n.has(f.group)) n.delete(f.group); else n.add(f.group); return n; })}
                >
                  <svg className="obj-arrow" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"
                    style={{ transform: isCollapsed ? 'rotate(0deg)' : 'rotate(90deg)' }}>
                    <path d="m9 6 6 6-6 6" />
                  </svg>
                  <span className="obj-group-label">{GROUPS.find((g) => g.key === f.group)?.label}</span>
                  <span className="obj-count mono">{f.count}</span>
                </div>
              );
            }
            const r = f.row;
            const isSel = selSet.has(r.id);
            const isEditing = editing?.key === r.key;
            return (
              <div
                key={r.key}
                id={`obj-${idx}`}
                data-idx={idx}
                data-kind={r.group}
                className={`obj-row${isSel ? ' sel' : ''}${activeKey === f.key ? ' active' : ''}`}
                role="treeitem"
                aria-level={2}
                aria-selected={isSel}
                title={`${r.primary}${r.secondary ? ` — ${r.secondary}` : ''}`}
                onClick={(e) => { setActiveKey(f.key); if (!isEditing) selectRow(r, e); }}
              >
                <span className="obj-arrow obj-arrow-leaf" aria-hidden="true" />
                <span className="obj-type"><Ico d={icoOf(r.group)} /></span>
                {isEditing ? (
                  <input
                    className="input obj-rename"
                    autoFocus
                    value={editing.value}
                    aria-label={`Rename ${r.primary}`}
                    onChange={(e) => setEditing({ key: r.key, value: e.target.value })}
                    onClick={(e) => e.stopPropagation()}
                    onBlur={commitRename}
                    onKeyDown={(e) => {
                      e.stopPropagation();
                      if (e.key === 'Enter') commitRename();
                      else if (e.key === 'Escape') setEditing(null);
                    }}
                  />
                ) : (
                  <span className="obj-label">
                    <span className={`obj-name${r.group === 'parts' || r.group === 'modules' ? ' mono' : ''}`}>{r.primary}</span>
                    {r.secondary && r.secondary !== r.primary && <span className="obj-sub">{trunc(r.secondary, 16)}</span>}
                  </span>
                )}
                <span className="obj-status">
                  {r.error && <span className="obj-dot" title="Has validation issues" aria-label="Has validation issues" />}
                  <button
                    type="button"
                    className={`obj-toggle${r.hidden ? ' off' : ''}`}
                    tabIndex={-1}
                    aria-label={r.hidden ? `Show ${r.primary}` : `Hide ${r.primary}`}
                    aria-pressed={!!r.hidden}
                    title={readOnly ? 'Editing wants a window of at least 1280 × 720' : (r.hidden ? 'Show (H)' : 'Hide (H)')}
                    onClick={(e) => { e.stopPropagation(); toggleVis(r); }}
                  >
                    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d={r.hidden ? EYE_OFF : EYE} />
                    </svg>
                  </button>
                  {(r.group === 'parts' || r.group === 'modules') && (
                    <button
                      type="button"
                      className={`obj-toggle${r.locked ? ' on' : ''}`}
                      tabIndex={-1}
                      aria-label={r.locked ? `Unlock ${r.primary}` : `Lock ${r.primary}`}
                      aria-pressed={!!r.locked}
                      title={readOnly ? 'Editing wants a window of at least 1280 × 720' : (r.locked ? 'Unlock (L)' : 'Lock (L)')}
                      onClick={(e) => { e.stopPropagation(); toggleLock(r); }}
                    >
                      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <path d={r.locked ? LOCK : UNLOCK} />
                      </svg>
                    </button>
                  )}
                </span>
              </div>
            );
          })}
          {end < flat.length && <div className="obj-spacer" style={{ height: (flat.length - end) * ROW_H }} aria-hidden="true" />}
          {flat.length === 0 && (
            <p className="dock-note obj-empty">
              {query || typeFilter !== 'all' ? 'Nothing matches this filter.' : 'Nothing on the board yet — place a part or draw a wire.'}
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
