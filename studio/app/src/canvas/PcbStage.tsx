// P7 PCB view — the board as the fab sees it. Footprints auto-place the
// first time a part appears (placement persists in design.pcb, so schematic
// edits never move your board); pads drag to re-place; a dashed ratsnest
// shows unsolved connections while straight-shot copper shows the estimated
// route. Read-only when the project is opened for viewing.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { PointerEvent as RPointerEvent, WheelEvent as RWheelEvent } from 'react';
import { listComps, listNets } from './model';
import type { CComp, Design } from './model';
import { pinNamesByComp } from './netroute';
import { chainCost, computeNetArt, totalPts } from './netart';
import type { NetArt } from './netart';
import { SYMBOLS, symbolFor, roundedPath } from '../../../site/js/viewer/schematic.mjs';

interface View { x: number; y: number; k: number }
interface Pad { pin: string; dx: number; dy: number }   // offsets in mm
interface Footprint { w: number; h: number; pads: Pad[] }
type Pt = { x: number; y: number };
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const S = 0.1;   // schematic symbol unit → mm

/** Physical footprint for a component: body size + pad offsets (mm). */
export function footprintOf(c: CComp, pinNames: string[]): Footprint {
  const def = SYMBOLS[symbolFor(c)] || SYMBOLS.generic;
  const w = Math.max(4, def.w * S + 3);
  const h = Math.max(2.5, def.h * S + 3);
  const pads: Pad[] = Object.entries(def.pins).map(([pin, p]) => ({ pin, dx: p.x * S, dy: p.y * S }));
  // Net-known pins the symbol doesn't declare: distribute along the bottom edge.
  const extras = (pinNames || []).filter((n) => !def.pins[n]);
  extras.forEach((n, i) => pads.push({ pin: n, dx: -w / 2 + (w * (i + 1)) / (extras.length + 1), dy: h / 2 }));
  return { w, h, pads };
}

/** Grid auto-placement for parts with no stored PCB position (mm, centered). */
export function autoPlacements(comps: CComp[], fpOf: (c: CComp) => Footprint, startY: number): Map<string, Pt> {
  const out = new Map<string, Pt>();
  const perRow = Math.max(4, Math.ceil(Math.sqrt(comps.length || 1)) + 1);
  let x = 0, y = startY, rowH = 0;
  comps.forEach((c, i) => {
    const fp = fpOf(c);
    if (i > 0 && i % perRow === 0) { x = 0; y += rowH + 7; rowH = 0; }
    out.set(c.id, { x: x + fp.w / 2, y: y + fp.h / 2 });
    x += fp.w + 8;
    rowH = Math.max(rowH, fp.h);
  });
  return out;
}

/** Σ p² ≥ this → chaining moves to the layout worker (bench in netart.ts). */
const HEAVY_COST = 500_000;

let sharedLayoutWorker: Worker | null = null;
function layoutWorker(): Worker | null {
  if (sharedLayoutWorker) return sharedLayoutWorker;
  try {
    sharedLayoutWorker = new Worker(new URL('./layout.worker.ts', import.meta.url), { type: 'module' });
    // A broken chunk (engine can't fetch it) drops us back to the sync path
    // on the next compute instead of leaving chains permanently empty.
    sharedLayoutWorker.onerror = () => { sharedLayoutWorker?.terminate(); sharedLayoutWorker = null; };
  } catch { sharedLayoutWorker = null; }
  return sharedLayoutWorker;
}

/** Observability for the perf harness (and debugging): which path ran, cost, ms. */
function markLayout(mode: string, pts: number, cost: number, ms: number) {
  const w = window as unknown as {
    __zsLayout?: { mode: string; pts: number; cost: number; ms: number; computes: number };
  };
  w.__zsLayout = { mode, pts, cost, ms, computes: (w.__zsLayout?.computes || 0) + 1 };
}

interface Props {
  design: Design;
  readOnly: boolean;
  dirty: number;                                   // bump → refit view
  onChange: (next: Design) => void;
}

export default function PcbStage({ design, readOnly, dirty, onChange }: Props) {
  const hostRef = useRef<HTMLDivElement>(null);
  const [view, setViewState] = useState<View>({ x: 80, y: 80, k: 3 });
  const viewRef = useRef(view);
  const setView = useCallback((v: View) => { viewRef.current = v; setViewState(v); }, []);
  const panRef = useRef<{ sx: number; sy: number; vx: number; vy: number } | null>(null);
  const dragRef = useRef<{ id: string; ox: number; oy: number; moved: boolean } | null>(null);
  const [dragPos, setDragPos] = useState<{ id: string; x: number; y: number } | null>(null);
  const [panning, setPanning] = useState(false);

  const comps = useMemo(() => listComps(design), [design]);
  const nets = useMemo(() => listNets(design), [design]);
  const pinNames = useMemo(() => pinNamesByComp(design), [design]);
  const fpMap = useMemo(() => new Map(comps.map((c) => [c.id, footprintOf(c, pinNames.get(c.id) || [])])), [comps, pinNames]);

  const place = useMemo(() => {
    const stored = (design as { pcb?: Record<string, Pt> }).pcb || {};
    const out = new Map<string, Pt>();
    const fresh: CComp[] = [];
    let maxY = -Infinity;
    for (const c of comps) {
      const s = stored[c.id];
      if (s && Number.isFinite(s.x) && Number.isFinite(s.y)) {
        out.set(c.id, { x: s.x, y: s.y });
        maxY = Math.max(maxY, s.y + (fpMap.get(c.id)?.h || 4) / 2);
      } else fresh.push(c);
    }
    if (fresh.length) for (const [k, v] of autoPlacements(fresh, (c) => fpMap.get(c.id)!, Number.isFinite(maxY) ? maxY + 10 : 0)) out.set(k, v);
    return out;
  }, [design, comps, fpMap]);

  const bounds = useMemo(() => {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const c of comps) {
      const p = place.get(c.id); const fp = fpMap.get(c.id);
      if (!p || !fp) continue;
      minX = Math.min(minX, p.x - fp.w / 2); maxX = Math.max(maxX, p.x + fp.w / 2);
      minY = Math.min(minY, p.y - fp.h / 2); maxY = Math.max(maxY, p.y + fp.h / 2);
    }
    if (!comps.length) return { minX: 0, minY: 0, maxX: 60, maxY: 40 };
    return { minX, minY, maxX, maxY };
  }, [comps, place, fpMap]);

  const fit = useCallback(() => {
    const el = hostRef.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const w = Math.max(1, bounds.maxX - bounds.minX + 16);
    const h = Math.max(1, bounds.maxY - bounds.minY + 16);
    const k = clamp(Math.min(r.width / w, r.height / h), 0.5, 12);
    const cx = (bounds.minX + bounds.maxX) / 2;
    const cy = (bounds.minY + bounds.maxY) / 2;
    setView({ k, x: r.width / 2 - cx * k, y: r.height / 2 - cy * k });
  }, [bounds, setView]);

  useEffect(() => { fit(); }, [dirty, fit]);        // refit on tab entry / big edits
  // eslint-disable-next-line react-hooks/exhaustive-deps

  const toWorld = (e: { clientX: number; clientY: number }): Pt => {
    const r = hostRef.current!.getBoundingClientRect();
    const v = viewRef.current;
    return { x: (e.clientX - r.left - v.x) / v.k, y: (e.clientY - r.top - v.y) / v.k };
  };

  const onWheel = (e: RWheelEvent<HTMLDivElement>) => {
    e.preventDefault();
    const r = hostRef.current!.getBoundingClientRect();
    const sx = e.clientX - r.left, sy = e.clientY - r.top;
    const v = viewRef.current;
    const k = clamp(v.k * (e.deltaY < 0 ? 1.15 : 1 / 1.15), 0.5, 12);
    const w = { x: (sx - v.x) / v.k, y: (sy - v.y) / v.k };
    setView({ k, x: sx - w.x * k, y: sy - w.y * k });
  };

  const onPointerDown = (e: RPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const target = e.target as Element;
    const pad = target.closest('[data-comp]');
    if (pad && !readOnly) {
      const id = pad.getAttribute('data-comp')!;
      const p = place.get(id)!;
      const w = toWorld(e);
      dragRef.current = { id, ox: w.x - p.x, oy: w.y - p.y, moved: false };
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
      return;
    }
    const v = viewRef.current;
    const r = hostRef.current!.getBoundingClientRect();
    panRef.current = { sx: e.clientX - r.left, sy: e.clientY - r.top, vx: v.x, vy: v.y };
    setPanning(true);
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  };

  const onPointerMove = (e: RPointerEvent<HTMLDivElement>) => {
    if (dragRef.current) {
      const g = dragRef.current;
      const w = toWorld(e);
      if (!g.moved && Math.hypot(w.x - g.ox - (place.get(g.id)?.x || 0), w.y - g.oy - (place.get(g.id)?.y || 0)) * viewRef.current.k < 3) return;
      g.moved = true;
      setDragPos({ id: g.id, x: w.x - g.ox, y: w.y - g.oy });
      return;
    }
    if (panRef.current) {
      const r = hostRef.current!.getBoundingClientRect();
      const p = panRef.current;
      setView({ ...viewRef.current, x: p.vx + (e.clientX - r.left - p.sx), y: p.vy + (e.clientY - r.top - p.sy) });
    }
  };

  const endGesture = () => {
    if (dragRef.current) {
      const g = dragRef.current;
      const d = dragPos;
      dragRef.current = null;
      setDragPos(null);
      if (g.moved && d && d.id === g.id) {
        const snapped = { x: Math.round(d.x / 0.5) * 0.5, y: Math.round(d.y / 0.5) * 0.5 };
        onChange({ ...design, pcb: { ...((design as { pcb?: Record<string, Pt> }).pcb || {}), [g.id]: snapped } } as Design);
      }
    }
    panRef.current = null;
    setPanning(false);
  };

  const posOf = (c: CComp): Pt => (dragPos && dragPos.id === c.id ? { x: dragPos.x, y: dragPos.y } : place.get(c.id) || { x: 0, y: 0 });

  // Ratsnest + estimated copper per net (mm coordinates; the view scales them).
  // P8f: computed once per input change — it used to recompute on EVERY
  // render, pan/zoom included. Ordinary boards stay synchronous; heavy ones
  // (Σ p² ≥ HEAVY_COST — a fat GND net is quadratic) hand the chaining to
  // the layout worker so edits and interaction keep the frame budget.
  const pts = useMemo(() => totalPts(nets), [nets]);
  const cost = useMemo(() => chainCost(nets), [nets]);
  const heavy = cost >= HEAVY_COST;
  const syncMs = useRef(0);
  const syncArt = useMemo(() => {
    if (heavy) return [];
    const t0 = performance.now();
    const out = computeNetArt(nets, place, fpMap, (p, r) => roundedPath(p, r));
    syncMs.current = performance.now() - t0;
    return out;
  }, [heavy, nets, place, fpMap]);
  const [workerArt, setWorkerArt] = useState<NetArt[] | null>(null);
  const reqRef = useRef(0);
  useEffect(() => {
    if (!heavy) { markLayout('sync', pts, cost, syncMs.current); return; }
    const w = layoutWorker();
    if (!w) {   // no worker available → keep the work (and the old behaviour) here
      const t0 = performance.now();
      const out = computeNetArt(nets, place, fpMap, (p, r) => roundedPath(p, r));
      markLayout('fallback', pts, cost, performance.now() - t0);
      setWorkerArt(out);
      return;
    }
    const id = ++reqRef.current;
    const onMsg = (ev: MessageEvent) => {
      const d = ev.data as { id?: number; art?: NetArt[]; ms?: number };
      if (d.id !== id || !d.art) return;
      setWorkerArt(d.art);                 // previous chains stand until this lands
      markLayout('worker', pts, cost, d.ms || 0);
      w.removeEventListener('message', onMsg);
    };
    w.addEventListener('message', onMsg);
    w.postMessage({ id, nets, place, fpMap });
    return () => w.removeEventListener('message', onMsg);
  }, [heavy, nets, place, fpMap, pts, cost]);
  const art = heavy ? (workerArt || []) : syncArt;

  const refdes = useMemo(() => {
    const m = new Map<string, string>();
    const counts: Record<string, number> = {};
    for (const c of comps) {
      const t = (c.type || 'U').replace(/[^a-z]/gi, '').slice(0, 2).toUpperCase() || 'U';
      counts[t] = (counts[t] || 0) + 1;
      m.set(c.id, `${t}${counts[t]}`);
    }
    return m;
  }, [comps]);

  const m = 6;   // outline margin
  return (
    <div
      ref={hostRef}
      className={`pcb-stage${panning ? ' is-panning' : ''}`}
      onWheel={onWheel}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={endGesture}
      onPointerCancel={endGesture}
      role="application"
      aria-label="PCB view — pads drag to re-place, wheel zooms, drag pans"
    >
      <svg className="pcb-svg">
        <g transform={`translate(${view.x} ${view.y}) scale(${view.k})`}>
          <rect
            className="pcb-outline"
            x={bounds.minX - m} y={bounds.minY - m}
            width={(bounds.maxX - bounds.minX) + 2 * m} height={(bounds.maxY - bounds.minY) + 2 * m}
            rx={2}
          />
          {[[bounds.minX - m, bounds.minY - m], [bounds.maxX + m, bounds.minY - m], [bounds.minX - m, bounds.maxY + m], [bounds.maxX + m, bounds.maxY + m]].map(([hx, hy], i) => (
            <circle key={i} className="pcb-hole" cx={hx + 3.5} cy={hy + 3.5} r={1.6} />
          ))}
          {art.map((n) => (
            <g key={n.id}>
              {n.chain.map(([a, b], i) => (
                <line key={`r${i}`} className="pcb-rat" x1={a.x} y1={a.y} x2={b.x} y2={b.y} />
              ))}
              <path className="pcb-copper" d={n.d} />
            </g>
          ))}
          {comps.map((c) => {
            if (c.hidden) return null;
            const p = posOf(c);
            const fp = fpMap.get(c.id)!;
            return (
              <g key={c.id} transform={`translate(${p.x} ${p.y})`}>
                <rect className="pcb-body" x={-fp.w / 2} y={-fp.h / 2} width={fp.w} height={fp.h} rx={1} />
                {fp.pads.map((pad, i) => (
                  <circle key={i} className="pcb-pad" data-comp={c.id} data-pin={pad.pin} cx={pad.dx} cy={pad.dy} r={0.75}>
                    <title>{`${refdes.get(c.id) || c.name} · ${pad.pin}`}</title>
                  </circle>
                ))}
                <text className="pcb-ref" x={0} y={-fp.h / 2 - 1.2} textAnchor="middle">{refdes.get(c.id) || ''}</text>
              </g>
            );
          })}
        </g>
      </svg>
      {comps.length === 0 && (
        <p className="pcb-empty">Nothing to place yet — add parts on the schematic first.</p>
      )}
      <p className="pcb-legend mono" aria-hidden="true">
        dashed = unconnected · solid = straight-shot estimate · drag a pad to re-place
      </p>
      <span className="visually-hidden">{`PCB: ${comps.length} parts, ${nets.length} nets`}</span>
    </div>
  );
}
