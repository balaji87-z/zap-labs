// Breadboard view (P11, plan §3.15) — the board as the bench sees it: a warm
// substrate with power rails, a hole grid around the centre channel, and the
// parts in their physical bodies (resistor bands from the value, LED domes,
// electrolytic cans, tactile buttons). Nets read as coloured jumper strands.
// The P10c Run lifecycle is visible HERE too: while Running the LED's bloom
// and the resistor scorch render from the solved current, and the button is a
// live control (§5.2 — transient, never touching the saved design).
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { PointerEvent as RPointerEvent, WheelEvent as RWheelEvent } from 'react';
import { listComps, listNets } from './model';
import type { Design } from './model';
import { kindOf } from './partdefs';
import type { PartSimState } from './simstore';
import { useSim } from './simstore';
import { ledBrightness, ledBloom } from './partstate';
import {
  breadGeo, placeParts, strandPath, strandColor, ledArt, resistorArt,
  capArt, buttonArt, icArt, railTagArt, PINLESS,
} from './breadart';
import type { PartPlace } from './breadart';

interface View { x: number; y: number; k: number }
type Pt = { x: number; y: number };
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const MIN_K = 0.5, MAX_K = 6;
const FIT_PAD = 60;

export default function BreadStage({
  design, readOnly, running, simStates, onToggleControl, dirty,
}: {
  design: Design;
  readOnly: boolean;
  running?: boolean;
  simStates?: Record<string, PartSimState>;
  onToggleControl?: (id: string) => void;
  dirty: number;
}) {
  const stageRef = useRef<HTMLDivElement>(null);
  const [view, setView] = useState<View>({ x: 0, y: 0, k: 1 });
  const viewRef = useRef(view);
  viewRef.current = view;
  const gestureRef = useRef<{ kind: 'pan'; sx: number; sy: number; vx: number; vy: number } | null>(null);
  const [panning, setPanning] = useState(false);
  const [placed, setPlaced] = useState(0);
  // §5.2: the pressed map is live-only — the button cap sinks while held down.
  const pressed = useSim((s) => s.pressed);

  const comps = useMemo(() => listComps(design), [design, dirty]);
  const nets = useMemo(() => listNets(design), [design, dirty]);

  // Pin ids per component from the design's own net connections.
  const pinsByComp = useMemo(() => {
    const m = new Map<string, string[]>();
    for (const n of nets) for (const cn of Array.isArray(n.connections) ? n.connections : []) {
      if (!cn || !cn.componentId) continue;
      if (!m.has(cn.componentId)) m.set(cn.componentId, []);
      const ids = m.get(cn.componentId)!;
      if (cn.pinId && !ids.includes(cn.pinId)) ids.push(cn.pinId);
    }
    return m;
  }, [nets]);

  // Deterministic placement (recomputed when the design changes — the
  // breadboard always reads the circuit as saved; no stored positions).
  const layout = useMemo(() => {
    const parts = placeParts(comps, kindOf, pinsByComp);
    setPlaced(parts.length);
    const geo = breadGeo(Math.max(10, comps.length + 2));
    return { parts, geo };
  }, [comps, pinsByComp]);

  // Hole lookup: pin holes first, then the part's PINLESS fallback.
  const holeFor = useCallback((compId: string, pinId: string | undefined): Pt | null => {
    const p = layout.parts.find((q: PartPlace) => q.id === compId);
    if (!p) return null;
    const hit = (pinId && p.pinHoles[pinId]) || p.pinHoles[PINLESS];
    return hit ? { ...hit } : { x: p.x, y: p.y };
  }, [layout]);

  const netStrands = useMemo(() => {
    const out: Array<{ d: string; color: string; net: string }> = [];
    nets.forEach((n, ni) => {
      const pts: Pt[] = [];
      for (const cn of Array.isArray(n.connections) ? n.connections : []) {
        const h = holeFor(cn.componentId, cn.pinId);
        if (h) pts.push(h);
      }
      for (let i = 1; i < pts.length; i++) {
        out.push({ d: strandPath(pts[i - 1], pts[i]), color: strandColor(n.name || n.id, ni), net: n.name || n.id });
      }
    });
    return out;
  }, [nets, holeFor]);

  const fit = useCallback(() => {
    const el = stageRef.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    // A stage that has not been laid out yet (a hidden tab) would fit to a
    // zero box and park the board at minimum zoom — wait for a real size.
    if (r.width < 40 || r.height < 40) return;
    const { geo } = layout;
    const k = clamp(Math.min((r.width - FIT_PAD * 2) / geo.boardW, (r.height - FIT_PAD * 2) / geo.boardH), MIN_K, MAX_K);
    const cx = geo.boardX + geo.boardW / 2;
    const cy = geo.boardY + geo.boardH / 2;
    setView({ x: r.width / 2 - cx * k, y: r.height / 2 - cy * k, k });
  }, [layout]);
  const fitRef = useRef(fit);
  const fitGeo = layout.geo;
  useEffect(() => { fitRef.current = fit; }, [fit]);
  // Re-fit only when the board itself changes size — not on every design
  // edit, which would yank the view back while the user is zoomed in.
  useEffect(() => { fit(); }, [fitGeo.boardW, fitGeo.boardH]); // eslint-disable-line react-hooks/exhaustive-deps

  const onWheel = useCallback((e: RWheelEvent<HTMLDivElement>) => {
    e.preventDefault();
    const el = stageRef.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const sx = e.clientX - r.left, sy = e.clientY - r.top;
    const v = viewRef.current;
    const f = e.deltaY < 0 ? 1.12 : 1 / 1.12;
    const k = clamp(v.k * f, MIN_K, MAX_K);
    setView({ x: sx - ((sx - v.x) / v.k) * k, y: sy - ((sy - v.y) / v.k) * k, k });
  }, []);

  const onPointerDown = useCallback((e: RPointerEvent<HTMLDivElement>) => {
    if (e.button === 2) return;
    const el = stageRef.current;
    if (!el) return;
    el.setPointerCapture(e.pointerId);
    const r0 = el.getBoundingClientRect();
    const sx = e.clientX - r0.left, sy = e.clientY - r0.top;
    const w = { x: (sx - viewRef.current.x) / viewRef.current.k, y: (sy - viewRef.current.y) / viewRef.current.k };
    // §5.2: the button is a live control while Running.
    if (running && !readOnly) {
      const hit = layout.parts.find((p: PartPlace) => Math.abs(w.x - p.x) < p.w / 2 + 1 && Math.abs(w.y - p.y) < p.h / 2 + 1);
      if (hit && hit.kind === 'button') { onToggleControl?.(hit.id); return; }
    }
    gestureRef.current = { kind: 'pan', sx, sy, vx: viewRef.current.x, vy: viewRef.current.y };
    setPanning(true);
  }, [layout, running, readOnly, onToggleControl]);

  const onPointerMove = useCallback((e: RPointerEvent<HTMLDivElement>) => {
    const g = gestureRef.current;
    if (!g) return;
    const el = stageRef.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    setView({ x: g.vx + (e.clientX - r.left - g.sx), y: g.vy + (e.clientY - r.top - g.sy), k: viewRef.current.k });
  }, []);

  const onPointerUp = useCallback(() => { gestureRef.current = null; setPanning(false); }, []);

  const { geo } = layout;
  const holeGrid = useMemo(() => {
    const holes: Array<{ x: number; y: number; key: string }> = [];
    for (let c = 0; c < geo.cols; c++) {
      for (const y of [...geo.rowsTop, ...geo.rowsBottom, geo.railTopY, geo.railBottomY]) {
        holes.push({ x: geo.originX + c * geo.pitch, y, key: `h${c}-${y}` });
      }
    }
    return holes;
  }, [geo]);

  return (
    <div className={`bb-stage${panning ? ' panning' : ''}`} ref={stageRef} onWheel={onWheel}
      onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp}
      onPointerLeave={onPointerUp} role="img"
      aria-label={`Breadboard: ${placed} part${placed === 1 ? '' : 's'} on the bench, ${netStrands.length} jumper strand${netStrands.length === 1 ? '' : 's'}${running ? ', simulation running' : ''}`}>
      <svg className="bb-svg" width="100%" height="100%">
        <g transform={`translate(${view.x} ${view.y}) scale(${view.k})`}>
          {/* the substrate */}
          <rect className="bb-board" x={geo.boardX} y={geo.boardY}
            width={geo.boardW} height={geo.boardH} rx={8} />
          {/* power-rail stripes */}
          <rect className="bb-stripe bb-stripe-pos" x={geo.boardX - 1} y={geo.railTopY - 3.4}
            width={geo.boardW + 2} height={1.6} rx={0.8} />
          <rect className="bb-stripe bb-stripe-neg" x={geo.boardX - 1} y={geo.railBottomY + 1.8}
            width={geo.boardW + 2} height={1.6} rx={0.8} />
          {/* the centre channel */}
          <rect className="bb-channel" x={geo.boardX + 0.6 * geo.pitch} y={geo.rowsTop[4] + 1.6}
            width={geo.boardW - 1.2 * geo.pitch} height={2 * geo.pitch - 3.2} />
          {/* column numbers every 5 columns */}
          {Array.from({ length: Math.ceil(geo.cols / 5) }, (_, i) => i * 5).map((c) => (
            <text key={c} className="bb-colnum" x={geo.originX + c * geo.pitch} y={geo.railTopY - 6} textAnchor="middle">{c + 1}</text>
          ))}
          {/* the hole grid */}
          {holeGrid.map((h) => (
            <rect key={h.key} className="bb-hole" x={h.x - 1.1} y={h.y - 1.1} width={2.2} height={2.2} rx={0.4} />
          ))}
          {/* jumper strands (under the parts) */}
          {netStrands.map((s, i) => (
            <g key={i} className="bb-strand-group">
              <path className="bb-strand-sheath" d={s.d} stroke={s.color} />
              <path className="bb-strand" d={s.d} stroke={s.color} data-net={s.net} />
            </g>
          ))}
          {/* the parts in their physical bodies */}
          {layout.parts.map((p: PartPlace) => {
            const st = simStates?.[p.id];
            return (
              <g key={p.id} className="bb-part" transform={`translate(${p.x} ${p.y})`} data-part={p.id} data-kind={p.kind}>
                {p.kind === 'resistor' && (() => {
                  const comp = comps.find((c) => c.id === p.id);
                  const art = resistorArt(comp?.value);
                  return (
                    <g>
                      <line className="bb-lead" x1={art.lead.x1} y1={art.lead.y1} x2={art.lead.x2} y2={art.lead.y2} />
                      <rect className="bb-res-body" x={art.body.x} y={art.body.y} width={art.body.w} height={art.body.h} rx={art.body.rx} />
                      {art.bands.map((b, i) => (
                        <rect key={i} className="bb-band" x={b.x} y={art.body.y} width={1.15} height={art.body.h} fill={b.color} data-band={i} />
                      ))}
                      {st?.resistor === 'hot' && <rect className="bb-res-scorch hot" x={art.body.x} y={art.body.y} width={art.body.w} height={art.body.h} rx={art.body.rx} />}
                      {st?.resistor === 'overload' && <rect className="bb-res-scorch" x={art.body.x} y={art.body.y} width={art.body.w} height={art.body.h} rx={art.body.rx} />}
                    </g>
                  );
                })()}
                {p.kind === 'led' && (() => {
                  const comp = comps.find((c) => c.id === p.id);
                  const art = ledArt(comp?.value, comp?.name || '');
                  const b = st?.led && st.led !== 'off' ? ledBrightness(st.amps).b : 0;
                  return (
                    <g>
                      {art.legs.map((l, i) => (
                        <line key={i} className="bb-lead" x1={l.x1} y1={l.y1} x2={l.x2} y2={l.y2} />
                      ))}
                      {b > 0 && <circle className="bb-led-bloom" cx={art.dome.cx} cy={art.dome.cy} r={ledBloom(b) * 0.5}
                        fill={art.color} opacity={Math.min(b, 1) * 0.55} style={{ filter: `blur(${(ledBloom(b) * 0.3).toFixed(1)}px)` }} />}
                      <circle className="bb-led-dome" cx={art.dome.cx} cy={art.dome.cy} r={art.dome.r} fill={art.color}
                        opacity={0.35 + Math.min(b, 1) * 0.65} />
                      <circle className="bb-led-lens" cx={art.dome.cx - 1.2} cy={art.dome.cy - 1.3} r={1.1} />
                    </g>
                  );
                })()}
                {(p.kind === 'electrolytic' || p.kind === 'ceramic') && (() => {
                  const art = capArt(p.kind === 'electrolytic' ? 'electrolytic' : 'ceramic');
                  return (
                    <g>
                      {art.can && (
                        <g>
                          <circle className="bb-cap-can" cx={art.can.cx} cy={art.can.cy} r={art.can.r} />
                          <rect className="bb-cap-stripe" x={art.stripe - 0.7} y={-art.can.r + 0.8} width={1.4} height={art.can.r * 2 - 1.6} />
                        </g>
                      )}
                      {art.disc && (
                        <g>
                          <ellipse className="bb-cap-disc" cx={art.disc.cx} cy={art.disc.cy} rx={art.disc.rx} ry={art.disc.ry} />
                          <line className="bb-lead" x1={-art.disc.rx} y1={0} x2={-art.disc.rx - 2.4} y2={0} />
                          <line className="bb-lead" x1={art.disc.rx} y1={0} x2={art.disc.rx + 2.4} y2={0} />
                        </g>
                      )}
                    </g>
                  );
                })()}
                {p.kind === 'button' && (() => {
                  const art = buttonArt();
                  return (
                    <g className={pressed[p.id] ? 'pressed' : undefined}>
                      <rect className="bb-btn-body" x={art.body.x} y={art.body.y} width={art.body.w} height={art.body.h} rx={art.body.rx} />
                      <circle className="bb-btn-cap" cx={art.cap.cx} cy={art.cap.cy} r={art.cap.r} />
                    </g>
                  );
                })()}
                {(p.kind === 'ic') && (() => {
                  const pins = pinsByComp.get(p.id) || [];
                  const art = icArt(pins.length);
                  return (
                    <g>
                      <rect className="bb-ic-body" x={art.body.x} y={art.body.y} width={art.body.w} height={art.body.h} rx={art.body.rx} />
                      <circle className="bb-ic-notch" cx={art.notch.cx} cy={art.notch.cy} r={art.notch.r} />
                    </g>
                  );
                })()}
                {(p.kind === 'supply' || p.kind === 'gnd') && (() => {
                  const art = railTagArt(p.kind === 'supply' ? '#C0392B' : '#2B2420');
                  const comp = comps.find((c) => c.id === p.id);
                  return (
                    <g>
                      <rect className={p.kind === 'supply' ? 'bb-railtag bb-railtag-pos' : 'bb-railtag bb-railtag-neg'}
                        x={art.tag.x} y={art.tag.y} width={art.tag.w} height={art.tag.h} rx={art.tag.rx} />
                      <text className="bb-railtext" x={0} y={1.6} textAnchor="middle">{p.kind === 'supply' ? (comp?.value || '+') : 'GND'}</text>
                    </g>
                  );
                })()}
                {p.kind === 'body' && <rect className="bb-body" x={-5} y={-3.4} width={10} height={6.8} rx={1.2} />}
              </g>
            );
          })}
        </g>
      </svg>
      <div className="bb-zoom-ctl" role="group" aria-label="Breadboard zoom">
        <button type="button" className="btn btn-ghost btn-xs" onClick={() => setView((v) => ({ ...v, k: clamp(v.k * 1.2, MIN_K, MAX_K) }))}>+</button>
        <button type="button" className="btn btn-ghost btn-xs" onClick={() => setView((v) => ({ ...v, k: clamp(v.k / 1.2, MIN_K, MAX_K) }))}>−</button>
        <button type="button" className="btn btn-ghost btn-xs" onClick={fit}>Fit</button>
      </div>
    </div>
  );
}
