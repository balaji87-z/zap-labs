// Library panel (spec §10.8): search with phrase quotes and minus-prefix
// exclusions, eight filter icons (mine, starred, has footprint, has
// sub-layout, has simulation model, has 3D model, has datasheet, has part
// number), sections (public / shared / mine / recent / starred), 48 px rows
// with thumbnail, name, manufacturer, two key specs and an availability dot,
// a detail drawer (Symbol / Footprint / 3D / Specs / Datasheet / Availability
// with Place, Star and Use-as-replacement), a quick-add strip of generic
// parts (footprint + value first), and drag-to-place onto the canvas.
import { useEffect, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent as RKeyboardEvent, DragEvent as RDragEvent } from 'react';
import { api } from '../api';
import type { CatalogPart } from '../api';
import { deviceTypeFor } from '../canvas/devicetype';
import { listComps } from '../canvas/model';
import type { Design } from '../canvas/model';
import { loadLibRecent, loadLibStars, saveLibRecent, saveLibStars } from '../prefs';
import { requestPlace } from '../selectbus';
import type { PlaceSpec } from '../selectbus';
import { useToast } from '../components/Toast';

type SectionKey = 'public' | 'mine' | 'shared' | 'recent' | 'starred';
type DrawerTab = 'symbol' | 'footprint' | '3d' | 'specs' | 'datasheet' | 'availability';

const SECTIONS: Array<{ key: SectionKey; label: string }> = [
  { key: 'public', label: 'Public' },
  { key: 'mine', label: 'Mine' },
  { key: 'shared', label: 'Shared' },
  { key: 'recent', label: 'Recent' },
  { key: 'starred', label: 'Starred' },
];

const FILTERS: Array<{ key: string; glyph: string; label: string; test: (p: CatalogPart, stars: Record<string, boolean>) => boolean }> = [
  { key: 'mine', glyph: '⌂', label: 'My parts', test: (p) => p.source === 'mine' },
  { key: 'starred', glyph: '★', label: 'Starred', test: (p, stars) => !!stars[p.id] },
  { key: 'footprint', glyph: '⌗', label: 'Has footprint', test: (p) => !!p.footprint },
  { key: 'sublayout', glyph: '⧉', label: 'Has sub-layout', test: (p) => !!((p.properties as any)?.sublayout) },
  { key: 'sim', glyph: '∿', label: 'Has simulation model', test: (p) => !!((p.properties as any)?.simulation || (p.properties as any)?.model) },
  { key: 'model3d', glyph: '◈', label: 'Has 3D model', test: (p) => !!((p.properties as any)?.model3d || (p.properties as any)?.['3d']) },
  { key: 'datasheet', glyph: '▤', label: 'Has datasheet', test: (p) => !!p.datasheet_url },
  { key: 'partnumber', glyph: '#', label: 'Has part number', test: (p) => !!p.part_number },
];

// `packages` names the footprint of a value that does not come in the first
// one listed: picking that value picks its footprint too.
const QUICK: Array<{ label: string; type: string; values: string[]; footprints: string[]; packages?: Record<string, string> }> = [
  { label: 'Resistor', type: 'resistor', values: ['10k', '4.7k', '1k', '100k', '0'], footprints: ['0603', '0402', '0805', '1206', 'THT'] },
  { label: 'Capacitor', type: 'capacitor', values: ['100nF', '10µF', '1µF', '10nF', '22pF'], footprints: ['0603', '0402', '0805', '1206', 'THT'] },
  { label: 'Inductor', type: 'inductor', values: ['10µH', '100µH', '1mH'], footprints: ['0603', '0805', '1206'] },
  { label: 'LED', type: 'led', values: ['red', 'green', 'blue', 'white'], footprints: ['0603', '0805', 'THT'] },
  // §5.4 — the potentiometer is a live control during Run (the wiper slider).
  { label: 'Potentiometer', type: 'potentiometer', values: ['10k', '1k', '100k', '50k'], footprints: ['THT', 'Panel'] },
  // P28 — semiconductors by part number. The value picks the placed type
  // (deviceTypeFor): a 2N3906 is a pnp, a BS250 a pmos.
  { label: 'Diode', type: 'diode', values: ['1N4148', '1N4007', '1N5819'], footprints: ['THT'] },
  { label: 'Transistor', type: 'transistor', values: ['2N2222', 'BC547', '2N3906'], footprints: ['TO-92'] },
  { label: 'MOSFET', type: 'mosfet', values: ['2N7000', 'IRLZ44N', 'BS250'], footprints: ['TO-92', 'TO-220'], packages: { IRLZ44N: 'TO-220' } },
  { label: 'Op-amp', type: 'opamp', values: ['LM358', 'TL072', 'MCP6002'], footprints: ['DIP-8'] },
];

// Defined in canvas/devicetype.ts, a module with no React in it, so the
// solver and the unit tests can import it too.
export { deviceTypeFor };

const guessType = (name: string) => {
  const n = name.toLowerCase();
  if (/resistor/.test(n)) return 'resistor';
  if (/capacitor/.test(n)) return 'capacitor';
  if (/inductor|coil/.test(n)) return 'inductor';
  if (/\bled/.test(n)) return 'led';
  if (/diode|zener|rectifier/.test(n)) return 'diode';
  if (/connector|header|socket/.test(n)) return 'connector';
  if (/transistor|mosfet|npn|pnp/.test(n)) return 'transistor';
  if (/sensor/.test(n)) return 'sensor';
  if (/module|esp|arduino/.test(n)) return 'module';
  if (/mcu|microcontroller|regulator|logic/.test(n)) return 'ic';
  return 'generic';
};

const propValue = (p: CatalogPart): string | undefined => {
  const props = (p.properties || {}) as Record<string, any>;
  for (const k of ['value', 'capacitance', 'resistance', 'inductance', 'voltage', 'current', 'frequency', 'power']) {
    if (props[k] !== undefined && props[k] !== null && props[k] !== '') return String(props[k]);
  }
  return undefined;
};

const specOf = (p: CatalogPart): PlaceSpec => ({
  type: guessType(p.name),
  name: p.name,
  value: propValue(p),
  footprint: p.footprint || undefined,
  partNumber: p.part_number || undefined,
  manufacturer: p.manufacturer || undefined,
  datasheet: p.datasheet_url || undefined,
});

const haystack = (p: CatalogPart) =>
  [p.name, p.manufacturer || '', p.category || '', p.part_number || '', p.footprint || '',
    ...Object.values(p.properties || {}).map(String)].join(' ').toLowerCase();

function parseQuery(q: string) {
  const phrases: string[] = []; const ands: string[] = []; const nots: string[] = [];
  const re = /"([^"]*)"|(\S+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(q))) {
    if (m[1] !== undefined) { if (m[1].trim()) phrases.push(m[1].trim().toLowerCase()); }
    else if (m[2]) {
      if (m[2].startsWith('-') && m[2].length > 1) nots.push(m[2].slice(1).toLowerCase());
      else if (m[2] !== '-') ands.push(m[2].toLowerCase());
    }
  }
  return { phrases, ands, nots };
}

interface Props {
  design: Design | undefined;
  sel: string[];
  readOnly: boolean;
  onChange: (next: Design) => void;
}

export default function LibraryPanel({ design, sel, readOnly, onChange }: Props) {
  const toast = useToast();
  const [status, setStatus] = useState<'loading' | 'ok' | 'err'>('loading');
  const [parts, setParts] = useState<CatalogPart[]>([]);
  const [reload, setReload] = useState(0);
  const [query, setQuery] = useState('');
  const [filters, setFilters] = useState<Set<string>>(new Set());
  const [section, setSection] = useState<SectionKey>('public');
  const [stars, setStars] = useState<Record<string, boolean>>(() => loadLibStars());
  const [recent, setRecent] = useState<string[]>(() => loadLibRecent());
  const [openId, setOpenId] = useState<string | null>(null);
  const [drawerTab, setDrawerTab] = useState<DrawerTab>('symbol');
  const [quick, setQuick] = useState<(typeof QUICK)[number] | null>(null);
  const [quickValue, setQuickValue] = useState('');
  const [quickFp, setQuickFp] = useState('');
  const [hi, setHi] = useState(0);
  const rowRefs = useRef<Array<HTMLDivElement | null>>([]);

  useEffect(() => {
    let live = true;
    setStatus('loading');
    api.catalog()
      .then((d) => { if (live) { setParts(d.components || []); setStatus('ok'); } })
      .catch(() => { if (live) { setParts([]); setStatus('err'); } });
    return () => { live = false; };
  }, [reload]);

  const shown = useMemo(() => {
    const { phrases, ands, nots } = parseQuery(query);
    const recentIdx = new Map(recent.map((id, i) => [id, i]));
    let list = parts.filter((p) => {
      const hay = haystack(p);
      if (!phrases.every((f) => hay.includes(f))) return false;
      if (!ands.every((a) => hay.includes(a))) return false;
      if (nots.some((n) => hay.includes(n))) return false;
      for (const f of FILTERS) {
        if (filters.has(f.key) && !f.test(p, stars)) return false;
      }
      return true;
    });
    if (section === 'mine') list = list.filter((p) => p.source === 'mine');
    else if (section === 'starred') list = list.filter((p) => stars[p.id]);
    else if (section === 'shared') list = [];
    else if (section === 'recent') {
      list = list.filter((p) => recentIdx.has(p.id)).sort((a, b) => (recentIdx.get(a.id)! - recentIdx.get(b.id)!));
    }
    return list;
  }, [parts, query, filters, section, stars, recent]);

  const open = openId ? parts.find((p) => p.id === openId) || null : null;
  const openIdx = useMemo(() => shown.findIndex((p) => p.id === openId), [shown, openId]);
  useEffect(() => { if (openId && openIdx < 0) setOpenId(null); }, [openId, openIdx]);

  const markRecent = (id: string) => {
    setRecent((r) => {
      const next = [id, ...r.filter((x) => x !== id)];
      saveLibRecent(next);
      return next;
    });
  };

  const placePart = (p: CatalogPart) => {
    if (readOnly) return;
    requestPlace(specOf(p));
    markRecent(p.id);
  };

  const toggleStar = (id: string) => {
    setStars((s) => {
      const next = { ...s, [id]: !s[id] };
      if (!next[id]) delete next[id];
      saveLibStars(next);
      return next;
    });
  };

  // "Use as replacement" — swap the single selected part's identity.
  const target = useMemo(() => {
    const comps = listComps(design);
    return sel.length === 1 ? comps.find((c) => c.id === sel[0]) || null : null;
  }, [design, sel]);
  const replaceWith = (p: CatalogPart) => {
    if (readOnly || !target) return;
    onChange({
      ...design,
      components: listComps(design).map((c) => (c.id === target.id ? {
        ...c,
        type: guessType(p.name),
        name: p.name,
        value: propValue(p) || c.value,
        footprint: p.footprint || c.footprint,
        partNumber: p.part_number || '',
        manufacturer: p.manufacturer || '',
        datasheet: p.datasheet_url || '',
      } : c)),
    });
    toast(`Replaced with ${p.name}`);
  };

  const openQuick = (q: (typeof QUICK)[number]) => {
    setQuick(q);
    setQuickValue(q.values[0]);
    setQuickFp(q.packages?.[q.values[0]] ?? q.footprints[0]);
  };
  const pickQuickValue = (value: string) => {
    setQuickValue(value);
    if (quick?.packages) setQuickFp(quick.packages[value] ?? quick.footprints[0]);
  };
  const placeQuick = () => {
    if (readOnly || !quick) return;
    // A semiconductor is placed as the device its value names; any other part as its entry's type.
    requestPlace({ type: deviceTypeFor(quick.label, quickValue) ?? quick.type, name: quick.label, value: quickValue, footprint: quickFp });
    setQuick(null);
  };

  const onListKey = (e: RKeyboardEvent<HTMLDivElement>) => {
    if (!shown.length) return;
    if (['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(e.key)) e.stopPropagation();
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const n = Math.max(0, Math.min(shown.length - 1, hi + (e.key === 'ArrowDown' ? 1 : -1)));
      setHi(n);
      rowRefs.current[n]?.focus();
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      const p = shown[hi];
      if (p) { setOpenId(p.id); setDrawerTab('symbol'); }
    }
  };

  const onRowDrag = (e: RDragEvent<HTMLDivElement>, p: CatalogPart) => {
    if (readOnly) return;
    e.dataTransfer.setData('application/zs-part', JSON.stringify(specOf(p)));
    e.dataTransfer.effectAllowed = 'copy';
  };

  const counts = (k: SectionKey) => {
    if (k === 'public') return parts.length;
    if (k === 'starred') return parts.filter((p) => stars[p.id]).length;
    if (k === 'recent') return recent.length;
    if (k === 'mine') return parts.filter((p) => p.source === 'mine').length;
    return 0;
  };

  return (
    <div className="lib">
      <div className="lib-toolbar">
        <label className="obj-search">
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
            <circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" />
          </svg>
          <input
            className="input obj-search-input lib-search"
            type="search"
            value={query}
            placeholder={'Search — "phrase" or -exclude'}
            aria-label="Search library"
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
        <div className="lib-filters" role="group" aria-label="Library filters">
          {FILTERS.map((f) => (
            <button
              key={f.key}
              type="button"
              className="lib-filter"
              aria-label={f.label}
              aria-pressed={filters.has(f.key)}
              title={f.label}
              onClick={() => setFilters((s) => {
                const n = new Set(s);
                if (n.has(f.key)) n.delete(f.key); else n.add(f.key);
                return n;
              })}
            >{f.glyph}</button>
          ))}
        </div>
        <div className="lib-quick-strip" role="group" aria-label="Quick add generic parts">
          {QUICK.map((q) => (
            <button
              key={q.label}
              type="button"
              className="chip lib-quick"
              aria-pressed={quick?.label === q.label}
              title={`Add a generic ${q.label.toLowerCase()} — pick footprint and value`}
              onClick={() => (quick?.label === q.label ? setQuick(null) : openQuick(q))}
            >+ {q.label}</button>
          ))}
        </div>
        {quick && (
          <div className="lib-quick-card" role="group" aria-label={`Place generic ${quick.label}`}>
            <label className="lib-quick-fp">
              <span className="insp-key">Footprint</span>
              <select className="select insp-input" value={quickFp} onChange={(e) => setQuickFp(e.target.value)}>
                {quick.footprints.map((f) => <option key={f} value={f}>{f}</option>)}
              </select>
            </label>
            <label className="lib-quick-fp">
              <span className="insp-key">Value</span>
              <select className="select insp-input" value={quickValue} onChange={(e) => pickQuickValue(e.target.value)}>
                {quick.values.map((v) => <option key={v} value={v}>{v}</option>)}
              </select>
            </label>
            <button
              type="button"
              className="btn btn-primary btn-xs"
              disabled={readOnly}
              title={readOnly ? 'Editing wants a window of at least 1280 × 720' : 'Place on the canvas'}
              onClick={placeQuick}
            >Place</button>
          </div>
        )}
        <div className="lib-sections" role="group" aria-label="Library sections">
          {SECTIONS.map((s) => (
            <button
              key={s.key}
              type="button"
              className="chip"
              aria-pressed={section === s.key}
              onClick={() => setSection(s.key)}
            >
              {s.label}{counts(s.key) ? <span className="lib-count mono">{counts(s.key)}</span> : null}
            </button>
          ))}
        </div>
      </div>

      <div
        className="lib-scroll"
        role="listbox"
        aria-label="Library parts"
        tabIndex={0}
        onKeyDown={onListKey}
      >
        {status === 'loading' && (
          <div className="lib-skeleton" aria-hidden="true">
            {[0, 1, 2, 3].map((i) => <div className="skeleton lib-skel-row" key={i} />)}
          </div>
        )}
        {status === 'err' && (
          <div className="lib-msg" role="alert">
            <p className="dock-note">The catalog didn’t load.</p>
            <button type="button" className="btn btn-secondary btn-xs" onClick={() => setReload((n) => n + 1)}>Retry</button>
          </div>
        )}
        {status === 'ok' && shown.length === 0 && (
          <div className="lib-msg">
            <p className="dock-note">
              {section === 'mine' ? 'Parts you create will appear here.'
                : section === 'shared' ? 'Nothing shared with you yet.'
                  : section === 'recent' ? 'Nothing placed yet — place a part and it lands here.'
                    : section === 'starred' ? 'Star parts from their detail drawer to keep them close.'
                      : query || filters.size ? 'No parts match this search.'
                        : 'No parts yet. Drag from Library or ask the agent.'}
            </p>
            {section === 'mine' && (
              <button type="button" className="btn btn-secondary btn-xs" disabled
                title="Part creation ships with the agent — upload a datasheet and it drafts the symbol, footprint and properties">
                Create part
              </button>
            )}
          </div>
        )}
        {status === 'ok' && shown.map((p, i) => {
          const specs = Object.values(p.properties || {}).slice(0, 2).map(String);
          const verified = p.verification_status === 'verified';
          return (
            <div
              key={p.id}
              ref={(el) => { rowRefs.current[i] = el; }}
              className={`lib-row${openId === p.id ? ' sel' : ''}`}
              role="option"
              aria-selected={openId === p.id}
              data-pn={p.part_number ? '1' : '0'}
              data-ds={p.datasheet_url ? '1' : '0'}
              tabIndex={i === hi ? 0 : -1}
              draggable={!readOnly}
              title={readOnly ? `${p.name} — viewing only` : `${p.name} — click for details, drag onto the canvas to place`}
              onFocus={() => setHi(i)}
              onDragStart={(e) => onRowDrag(e, p)}
              onClick={() => { setOpenId(p.id); setDrawerTab('symbol'); }}
            >
              <span className="lib-thumb" aria-hidden="true">{p.name.slice(0, 1).toUpperCase()}</span>
              <span className="lib-main">
                <span className="lib-name">{p.name}</span>
                <span className="lib-meta">{p.manufacturer || 'Generic'} · {p.category}</span>
              </span>
              <span className="lib-specs mono">{specs.join(' ')}</span>
              <span
                className={`lib-dot${verified ? ' ok' : ''}`}
                title={verified ? 'Verified part' : 'Community part — not verified'}
                aria-label={verified ? 'Verified' : 'Unverified'}
              />
            </div>
          );
        })}
      </div>

      {open && (
        <div className="lib-drawer" role="region" aria-label={`Details: ${open.name}`}>
          <div className="lib-drawer-tabs" role="tablist" aria-label="Part details">
            {(['symbol', 'footprint', '3d', 'specs', 'datasheet', 'availability'] as DrawerTab[]).map((t) => (
              <button
                key={t}
                type="button"
                role="tab"
                id={`lib-tab-${t}`}
                aria-selected={drawerTab === t}
                aria-controls={`lib-panel-${t}`}
                className="lib-dtab"
                onClick={() => setDrawerTab(t)}
              >
                {t === '3d' ? '3D' : t.charAt(0).toUpperCase() + t.slice(1)}
              </button>
            ))}
          </div>
          <div className="lib-drawer-body" role="tabpanel" id={`lib-panel-${drawerTab}`} aria-labelledby={`lib-tab-${drawerTab}`}>
            {drawerTab === 'symbol' && (
              <>
                <p className="insp-note">Symbol <span className="mono">{open.symbol || open.name}</span> — {open.pins?.length || 0} pins</p>
                {!!open.pins?.length && (
                  <dl className="insp-kv">
                    {open.pins.map((pin) => (
                      <span key={pin.number} style={{ display: 'contents' }}>
                        <dt className="mono">{pin.number}. {pin.name}</dt>
                        <dd>{pin.type}{pin.voltageRange ? ` · ${pin.voltageRange}` : ''}</dd>
                      </span>
                    ))}
                  </dl>
                )}
              </>
            )}
            {drawerTab === 'footprint' && (
              <>
                <p className="insp-note mono">{open.footprint || 'No footprint linked'}</p>
                <p className="insp-note">Footprint drawing lands with the PCB view (P7).</p>
              </>
            )}
            {drawerTab === '3d' && (
              <p className="insp-note">3D preview lands with the 3D view (P7).</p>
            )}
            {drawerTab === 'specs' && (
              <dl className="insp-kv">
                <dt>Part number</dt><dd className="mono">{open.part_number || '—'}</dd>
                <dt>Manufacturer</dt><dd>{open.manufacturer || '—'}</dd>
                <dt>Category</dt><dd>{open.category}</dd>
                <dt>Footprint</dt><dd className="mono">{open.footprint || '—'}</dd>
                <dt>License</dt><dd>{open.license || '—'}</dd>
                <dt>Version</dt><dd className="mono">{open.version || '—'}</dd>
                {Object.entries(open.properties || {}).map(([k, v]) => (
                  <span key={k} style={{ display: 'contents' }}>
                    <dt>{k}</dt><dd className="mono">{String(v)}</dd>
                  </span>
                ))}
              </dl>
            )}
            {drawerTab === 'datasheet' && (
              open.datasheet_url
                ? <p className="insp-note"><a href={open.datasheet_url} target="_blank" rel="noreferrer">Open datasheet</a></p>
                : <p className="insp-note">No datasheet linked.</p>
            )}
            {drawerTab === 'availability' && (
              <>
                <span className={`chip${open.verification_status === 'verified' ? ' chip-ok' : ''}`}>
                  {open.verification_status === 'verified' ? 'Verified' : 'Unverified'}
                </span>
                <p className="insp-note">Live stock and pricing open at the distributor — the BOM panel links every group across catalogs.</p>
              </>
            )}
          </div>
          <div className="lib-drawer-actions">
            <button
              type="button"
              className="btn btn-primary btn-xs"
              disabled={readOnly}
              title={readOnly ? 'Editing wants a window of at least 1280 × 720' : 'Place on the canvas'}
              onClick={() => placePart(open)}
            >Place</button>
            <button
              type="button"
              className="btn btn-secondary btn-xs"
              aria-pressed={!!stars[open.id]}
              title={stars[open.id] ? 'Remove from Starred' : 'Add to Starred'}
              onClick={() => toggleStar(open.id)}
            >{stars[open.id] ? '★ Starred' : '☆ Star'}</button>
            <button
              type="button"
              className="btn btn-secondary btn-xs"
              disabled={readOnly || !target}
              title={target ? `Replace the selected part with ${open.name}` : 'Select a single part on the canvas first'}
              onClick={() => replaceWith(open)}
            >Use as replacement</button>
            <button
              type="button"
              className="btn btn-ghost btn-xs lib-drawer-close"
              aria-label="Close part details"
              onClick={() => setOpenId(null)}
            >Close</button>
          </div>
        </div>
      )}
    </div>
  );
}
