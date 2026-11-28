// PCB view (P7; real footprints and routed copper P18) — the board as the fab
// will make it. Everything drawn here comes from the board model (pcb.ts):
// the same land patterns, placement, outline and silkscreen the Gerbers
// carry. Parts place themselves the first time they appear and stay where
// they are dragged (design.pcb, so schematic edits never move the board);
// a double-click turns a part a quarter turn. Copper is the autorouter's:
// routed per layer, with any connection it could not make left as a dashed
// line and counted in the status. The toolbar's "Ground pour" switch is stored
// in the design (design.fab.pour) and fills the free bottom layer with ground
// copper, drawn as the rectangles the Gerbers carry. Read-only when the
// project is opened for viewing.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { PointerEvent as RPointerEvent } from 'react';
import { listComps, listNets, refdesMap } from './model';
import type { Design } from './model';
import { chainCost, totalPts } from './netart';
import { boardOf, storedPcb } from './pcb';
import type { BoardPart } from './pcb';
import { partSilk } from './silk';
import { copperFor } from './fabwork';
import type { CopperResult } from './fabwork';
import { fabSettingsOf } from './pcbpour';

interface View { x: number; y: number; k: number }
type Pt = { x: number; y: number };
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const mm = (v: number): string => String(Math.round(v * 1000) / 1000);

/** Observability for the perf harness (and debugging): where routing ran, its size, ms. */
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
  // The part under the last press. The host captures the pointer, so a
  // double-click's own target is the host, not the pad that was pressed.
  const pressed = useRef<string | null>(null);

  const comps = useMemo(() => listComps(design), [design]);
  const nets = useMemo(() => listNets(design), [design]);
  const board = useMemo(() => boardOf(design, refdesMap(comps)), [design, comps]);
  const partById = useMemo(() => new Map(board.parts.map((p) => [p.id, p])), [board]);

  // Routed copper for this design. It is asked for once per design object
  // (fabwork.ts keeps the answer), never per render: pan and zoom only move
  // the picture. Until the answer for THIS design lands nothing is drawn as
  // copper, so a stale route is never shown against moved pads.
  const [routed, setRouted] = useState<{ design: Design; result: CopperResult } | null>(null);
  const pts = useMemo(() => totalPts(nets), [nets]);
  const cost = useMemo(() => chainCost(nets), [nets]);
  useEffect(() => {
    let live = true;
    copperFor(design).then((result) => {
      if (!live) return;
      setRouted({ design, result });
      markLayout(result.mode, pts, cost, result.ms);
    });
    return () => { live = false; };
  }, [design, pts, cost]);
  const copper = routed && routed.design === design ? routed.result : null;

  const bounds = board.outline;
  const fit = useCallback(() => {
    const el = hostRef.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const w = Math.max(1, bounds.maxX - bounds.minX + 4);
    const h = Math.max(1, bounds.maxY - bounds.minY + 4);
    const k = clamp(Math.min(r.width / w, r.height / h), 0.5, 40);
    const cx = (bounds.minX + bounds.maxX) / 2;
    const cy = (bounds.minY + bounds.maxY) / 2;
    setView({ k, x: r.width / 2 - cx * k, y: r.height / 2 - cy * k });
  }, [bounds, setView]);

  useEffect(() => { fit(); }, [dirty, fit]);        // refit on tab entry / big edits

  const toWorld = (e: { clientX: number; clientY: number }): Pt => {
    const r = hostRef.current!.getBoundingClientRect();
    const v = viewRef.current;
    return { x: (e.clientX - r.left - v.x) / v.k, y: (e.clientY - r.top - v.y) / v.k };
  };

  // The wheel zooms the board instead of scrolling the page. React registers
  // its wheel handler as passive, where preventDefault is refused, so this
  // one is attached directly.
  useEffect(() => {
    const el = hostRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = el.getBoundingClientRect();
      const sx = e.clientX - r.left, sy = e.clientY - r.top;
      const v = viewRef.current;
      const k = clamp(v.k * (e.deltaY < 0 ? 1.15 : 1 / 1.15), 0.5, 40);
      const w = { x: (sx - v.x) / v.k, y: (sy - v.y) / v.k };
      setView({ k, x: sx - w.x * k, y: sy - w.y * k });
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [setView]);

  const onPointerDown = (e: RPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const target = e.target as Element;
    // The toolbar's buttons take their own clicks: no pan, no part.
    if (target.closest('.pcb-tools')) { pressed.current = null; return; }
    const hit = target.closest('[data-comp]');
    pressed.current = hit ? hit.getAttribute('data-comp') : null;
    if (hit && !readOnly) {
      const id = hit.getAttribute('data-comp')!;
      const p = partById.get(id)!;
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
      const p = partById.get(g.id);
      if (!g.moved && Math.hypot(w.x - g.ox - (p?.x || 0), w.y - g.oy - (p?.y || 0)) * viewRef.current.k < 3) return;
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

  // A placement keeps whatever else is stored for the part (its rotation).
  const place = (id: string, next: { x: number; y: number; rot?: number }) => {
    const stored = storedPcb(design);
    onChange({ ...design, pcb: { ...stored, [id]: { ...(stored[id] || {}), ...next } } } as Design);
  };

  const endGesture = () => {
    if (dragRef.current) {
      const g = dragRef.current;
      const d = dragPos;
      dragRef.current = null;
      setDragPos(null);
      if (g.moved && d && d.id === g.id) place(g.id, { x: Math.round(d.x / 0.5) * 0.5, y: Math.round(d.y / 0.5) * 0.5 });
    }
    panRef.current = null;
    setPanning(false);
  };

  const onDoubleClick = () => {
    if (readOnly) return;
    const p = pressed.current ? partById.get(pressed.current) : undefined;
    if (p) place(p.id, { x: p.x, y: p.y, rot: (p.rot + 90) % 360 });
  };

  const settings = fabSettingsOf(design);
  const togglePour = () => {
    const fab = { ...((design as { fab?: Record<string, unknown> }).fab || {}) };
    if (settings.pour) delete fab.pour; else fab.pour = true;
    onChange({ ...design, fab } as Design);
  };

  const shift = (p: BoardPart): Pt => (dragPos && dragPos.id === p.id ? { x: dragPos.x - p.x, y: dragPos.y - p.y } : { x: 0, y: 0 });
  const path = (points: Pt[]) => points.map((q, i) => `${i ? 'L' : 'M'}${mm(q.x)},${mm(q.y)}`).join(' ');

  const routing = copper?.routing;
  const check = copper?.check;
  const status = !board.parts.length ? ''
    : !copper ? 'routing…'
    : !routing!.connections ? 'no connections to route'
    : `${routing!.routed} of ${routing!.connections} connection${routing!.connections === 1 ? '' : 's'} routed · clearance check ${check!.ok ? 'passed' : `failed (${check!.count})`}`;
  const pours = routing?.pours;
  const pourStatus = !pours ? ''
    : pours.length ? ` · ground pour ${mm(Math.round(pours[0].area))} mm² on ${board.nets[pours[0].net].name}`
    : ` · no ground pour: ${routing!.pourNote}`;

  return (
    <div
      ref={hostRef}
      className={`pcb-stage${panning ? ' is-panning' : ''}${dragPos ? ' is-dragging' : ''}`}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={endGesture}
      onPointerCancel={endGesture}
      onDoubleClick={onDoubleClick}
      role="application"
      aria-label="PCB view — drag a part to move it, double-click to turn it, wheel zooms, drag the board to pan"
      data-routed={copper ? `${routing!.routed}/${routing!.connections}` : 'pending'}
      data-check={copper ? (check!.ok ? 'pass' : 'fail') : 'pending'}
      data-pour={!copper || !pours ? 'off' : pours.length ? 'on' : 'none'}
    >
      <svg className="pcb-svg">
        <g transform={`translate(${view.x} ${view.y}) scale(${view.k})`}>
          <rect
            className="pcb-outline"
            x={bounds.minX} y={bounds.minY}
            width={bounds.maxX - bounds.minX} height={bounds.maxY - bounds.minY}
          />
          {board.holes.map((h, i) => (
            <circle key={i} className="pcb-hole" cx={h.x} cy={h.y} r={h.d / 2} />
          ))}
          {routing && (
            <g className="pcb-routed">
              {(pours || []).map((pour, i) => (
                <path
                  key={`pour${i}`}
                  className={`pcb-pour ${pour.layer === 0 ? 'pcb-l-top' : 'pcb-l-bottom'}`}
                  data-net={board.nets[pour.net].name}
                  data-rects={pour.rects.length}
                  d={pour.rects.map((r) => `M${mm(r.x0)},${mm(r.y0)}H${mm(r.x1)}V${mm(r.y1)}H${mm(r.x0)}Z`).join('')}
                />
              ))}
              {[1, 0].map((layer) => routing.tracks.filter((t) => t.layer === layer).map((t, i) => (
                <path
                  key={`${layer}-${i}`}
                  className={`pcb-copper ${layer === 0 ? 'pcb-l-top' : 'pcb-l-bottom'}`}
                  data-net={board.nets[t.net].name}
                  style={{ strokeWidth: t.width }}
                  d={path(t.pts)}
                />
              )))}
              {routing.vias.map((v, i) => (
                <g key={`v${i}`}>
                  <circle className="pcb-via" cx={v.x} cy={v.y} r={v.d / 2} />
                  <circle className="pcb-drill" cx={v.x} cy={v.y} r={v.drill / 2} />
                </g>
              ))}
              {routing.unrouted.map((u, i) => {
                const a = board.pads[u.a];
                const b = board.pads[u.b];
                return <line key={`u${i}`} className="pcb-rat" data-net={board.nets[u.net].name} x1={a.x} y1={a.y} x2={b.x} y2={b.y} />;
              })}
            </g>
          )}
          {board.parts.map((p) => {
            const d = shift(p);
            const silk = partSilk(board, p);
            return (
              <g key={p.id} className={`pcb-part${p.fp.generic ? ' is-generic' : ''}`} data-ref={p.ref} transform={`translate(${d.x} ${d.y})`}>
                {p.body.round
                  ? <circle className="pcb-body" data-comp={p.id} cx={p.x} cy={p.y} r={p.body.w / 2} />
                  : <rect className="pcb-body" data-comp={p.id} x={p.x - p.body.w / 2} y={p.y - p.body.h / 2} width={p.body.w} height={p.body.h} />}
                <path className="pcb-silk" style={{ strokeWidth: silk.width }} d={silk.lines.map(([x1, y1, x2, y2]) => `M${mm(x1)},${mm(y1)} L${mm(x2)},${mm(y2)}`).join(' ')} />
                {silk.dots.map((dot, i) => <circle key={`d${i}`} className="pcb-silk-dot" cx={dot.x} cy={dot.y} r={dot.d / 2} />)}
                {p.pads.map((pi) => {
                  const pad = board.pads[pi];
                  const net = pad.net >= 0 ? board.nets[pad.net].name : 'not connected';
                  const title = <title>{`${p.ref} · pad ${pad.num}${pad.pin ? ` · ${pad.pin}` : ''} · ${net}`}</title>;
                  const cls = `pcb-pad ${pad.drill > 0 ? 'pcb-pad-tht' : 'pcb-pad-smd'}`;
                  return (
                    <g key={pi}>
                      {pad.shape === 'circle'
                        ? <circle className={cls} data-comp={p.id} data-pin={pad.pin || pad.num} cx={pad.x} cy={pad.y} r={pad.w / 2}>{title}</circle>
                        : <rect className={cls} data-comp={p.id} data-pin={pad.pin || pad.num} x={pad.x - pad.w / 2} y={pad.y - pad.h / 2} width={pad.w} height={pad.h}>{title}</rect>}
                      {pad.drill > 0 && <circle className="pcb-drill" cx={pad.x} cy={pad.y} r={pad.drill / 2} />}
                    </g>
                  );
                })}
              </g>
            );
          })}
        </g>
      </svg>
      {comps.length === 0 && (
        <p className="pcb-empty">Nothing to place yet — add parts on the schematic first.</p>
      )}
      {comps.length > 0 && board.parts.length === 0 && (
        <p className="pcb-empty">Nothing here has a footprint yet — ground and rail labels are not parts.</p>
      )}
      {board.parts.length > 0 && (
        <div className="pcb-tools" role="toolbar" aria-label="PCB tools">
          <button
            type="button"
            className="pcb-tool"
            aria-pressed={settings.pour}
            disabled={readOnly}
            onClick={togglePour}
            title="Fill the free bottom layer with copper joined to the ground net"
          >
            Ground pour
          </button>
        </div>
      )}
      <p className="pcb-legend mono" aria-hidden="true">
        <span className="pcb-key pcb-key-top" /> top copper · <span className="pcb-key pcb-key-bottom" /> bottom copper · dashed = not routed · drag a part to move it, double-click to turn it
      </p>
      {status && <p className="pcb-status mono" role="status" data-testid="pcb-status">{status}{pourStatus}</p>}
      <span className="sr-only">{`PCB: ${board.parts.length} parts with footprints, ${board.nets.length} nets`}</span>
    </div>
  );
}
