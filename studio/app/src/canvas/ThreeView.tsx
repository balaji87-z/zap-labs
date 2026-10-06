// P7 3D view — the placed board as an axonometric turntable. Hand-rolled SVG
// projection (no WebGL): the board extrudes from design.pcb placements, part
// bodies rise as family-coloured prisms with pin stubs, drag orbits, wheel
// zooms, and the view refits when the tab opens or the revision changes.
// Ships as a lazy chunk to keep the editor bundle under budget.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { PointerEvent as RPointerEvent, WheelEvent as RWheelEvent } from 'react';
import { listComps } from './model';
import type { Design } from './model';
import { pinNamesByComp } from './netroute';
import { footprintOf } from './PcbStage';

interface Pt { x: number; y: number }

/** Colour per part family — matching the palette the site uses for symbols. */
function familyColor(type: string): string {
  const t = type.toLowerCase();
  if (/mcu|esp|cpu|controller/.test(t)) return '#33628C';
  if (/led|light/.test(t)) return '#D94F3D';
  if (/sensor|dht|therm/.test(t)) return '#2F7D6B';
  if (/resistor|capacitor|inductor|passive/.test(t)) return '#B8892B';
  if (/button|switch/.test(t)) return '#7A5AA0';
  if (/power|battery|regulator/.test(t)) return '#C2410C';
  if (/connector|header|gpio/.test(t)) return '#6B7A8C';
  return '#8A7F74';
}

export default function ThreeView({ design, dirty }: { design: Design; dirty: number }) {
  const hostRef = useRef<HTMLDivElement>(null);
  const [yaw, setYaw] = useState(-0.62);          // radians around Z
  const [pitch, setPitch] = useState(0.52);       // tilt from the plane
  const [zoom, setZoom] = useState(1);
  const drag = useRef<{ x: number; y: number; yaw: number; pitch: number } | null>(null);
  const [vWidth, setVWidth] = useState(900);
  const [vHeight, setVHeight] = useState(560);

  const comps = useMemo(() => listComps(design), [design]);
  const pinNames = useMemo(() => pinNamesByComp(design), [design]);
  const items = useMemo(() => {
    const stored = (design as { pcb?: Record<string, Pt> }).pcb || {};
    return comps.filter((c) => !c.hidden).map((c) => {
      const fp = footprintOf(c, pinNames.get(c.id) || []);
      const s = stored[c.id];
      // Mirror PcbStage: stored mm placement, else auto-place on a row grid.
      const p = s && Number.isFinite(s.x) && Number.isFinite(s.y)
        ? s
        : { x: 20 + (comps.indexOf(c) % 5) * 24, y: 20 + Math.floor(comps.indexOf(c) / 5) * 20 };
      return { id: c.id, type: c.type || '', name: c.name || '', p, fp, color: familyColor(c.type || '') };
    });
  }, [comps, design, pinNames]);

  const bounds = useMemo(() => {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const it of items) {
      minX = Math.min(minX, it.p.x - it.fp.w / 2); maxX = Math.max(maxX, it.p.x + it.fp.w / 2);
      minY = Math.min(minY, it.p.y - it.fp.h / 2); maxY = Math.max(maxY, it.p.y + it.fp.h / 2);
    }
    if (!items.length) return { minX: -10, minY: -10, maxX: 70, maxY: 50 };
    return { minX, minY, maxX, maxY };
  }, [items]);

  useEffect(() => {
    const el = hostRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => {
      const r = el.getBoundingClientRect();
      setVWidth(Math.max(200, r.width));
      setVHeight(Math.max(160, r.height));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Fit zoom so the board (plus margin) always fills the view.
  useEffect(() => {
    const spanX = bounds.maxX - bounds.minX + 24;
    const spanY = bounds.maxY - bounds.minY + 24;
    const fit = Math.min(vWidth / (spanX * 1.15), vHeight / (spanY * 0.85));
    setZoom(Math.max(0.4, Math.min(6, fit)));
  }, [bounds, vWidth, vHeight, dirty]);

  const project = useCallback((wx: number, wy: number, wz: number): [number, number] => {
    // Rotate about the board centre (yaw around Z), then tilt (pitch),
    // then flatten — a true axonometric view, sorted back-to-front.
    const cx = (bounds.minX + bounds.maxX) / 2;
    const cy = (bounds.minY + bounds.maxY) / 2;
    const dx = wx - cx;
    const dy = wy - cy;
    const c = Math.cos(yaw), s = Math.sin(yaw);
    const rx = dx * c - dy * s;
    const ry = dx * s + dy * c;
    const cp = Math.cos(pitch);
    const sx = rx * zoom;
    const sy = ry * zoom * cp - wz * zoom;
    return [vWidth / 2 + sx, vHeight / 2 + sy];
  }, [bounds, yaw, pitch, zoom, vWidth, vHeight]);

  const onPointerDown = (e: RPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    drag.current = { x: e.clientX, y: e.clientY, yaw, pitch };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  };
  const onPointerMove = (e: RPointerEvent<HTMLDivElement>) => {
    if (!drag.current) return;
    const d = drag.current;
    setYaw(d.yaw + (e.clientX - d.x) * 0.008);
    setPitch(Math.max(0.15, Math.min(1.35, d.pitch + (e.clientY - d.y) * 0.006)));
  };
  const endDrag = () => { drag.current = null; };
  const onWheel = (e: RWheelEvent<HTMLDivElement>) => {
    e.preventDefault();
    setZoom((z) => Math.max(0.4, Math.min(6, z * (e.deltaY < 0 ? 1.12 : 1 / 1.12))));
  };

  // Painter's order: back-to-front by rotated depth, then by height.
  const depthKey = useCallback((wx: number, wy: number) => {
    const cx = (bounds.minX + bounds.maxX) / 2;
    const cy = (bounds.minY + bounds.maxY) / 2;
    const dx = wx - cx, dy = wy - cy;
    return dx * Math.sin(yaw) + dy * Math.cos(yaw);
  }, [bounds, yaw]);

  const m = 8;
  const corners: Pt[] = [
    { x: bounds.minX - m, y: bounds.minY - m }, { x: bounds.maxX + m, y: bounds.minY - m },
    { x: bounds.maxX + m, y: bounds.maxY + m }, { x: bounds.minX - m, y: bounds.maxY + m },
  ];
  const H = 2.2;   // board thickness (mm)
  const topFace = corners.map((p) => project(p.x, p.y, H));
  const botFace = corners.map((p) => project(p.x, p.y, 0));
  const poly = (pts: Array<[number, number]>) => pts.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
  const facePath = (a: Pt, b: Pt, h: number): string => {
    const p1 = project(a.x, a.y, h); const p2 = project(b.x, b.y, h);
    const p3 = project(b.x, b.y, 0); const p4 = project(a.x, a.y, 0);
    return poly([p1, p2, p3, p4]);
  };

  const parts3d = items
    .map((it) => ({ it, depth: depthKey(it.p.x, it.p.y) }))
    .sort((a, b) => a.depth - b.depth);

  return (
    <div
      ref={hostRef}
      className="pcb-stage three-stage"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      onWheel={onWheel}
      role="application"
      aria-label="3D board view — drag to rotate, wheel to zoom"
      data-yaw={yaw.toFixed(3)}
    >
      <svg className="pcb-svg" viewBox={`0 0 ${vWidth} ${vHeight}`}>
        {/* board shadow */}
        <polygon className="p3d-shadow" points={poly(botFace)} fill="rgba(0,0,0,.28)" transform="translate(6 10)" />
        {/* board side walls */}
        {corners.map((p, i) => {
          const q = corners[(i + 1) % 4];
          return <polygon key={i} className="p3d-face" points={facePath(p, q, H)} fill="#0B2E26" stroke="#0E3A2F" strokeWidth="0.6" />;
        })}
        {/* board top */}
        <polygon className="p3d-top" points={poly(topFace)} fill="#0E3A2F" stroke="#E8E4D8" strokeWidth="0.5" />
        {/* parts: prism side walls + top, family-coloured, then pin stubs */}
        {parts3d.map(({ it }) => {
          const ph = it.type.toLowerCase().includes('mcu') ? 3.2 : it.type.toLowerCase().includes('led') ? 2.6 : 1.8;
          const cA = { x: it.p.x - it.fp.w / 2, y: it.p.y - it.fp.h / 2 };
          const cB = { x: it.p.x + it.fp.w / 2, y: it.p.y - it.fp.h / 2 };
          const cC = { x: it.p.x + it.fp.w / 2, y: it.p.y + it.fp.h / 2 };
          const cD = { x: it.p.x - it.fp.w / 2, y: it.p.y + it.fp.h / 2 };
          return (
            <g key={it.id} className="p3d-part">
              <polygon points={facePath(cA, cB, ph)} fill={it.color} opacity="0.92" />
              <polygon points={facePath(cB, cC, ph)} fill={it.color} opacity="0.78" />
              <polygon points={facePath(cC, cD, ph)} fill={it.color} opacity="0.85" />
              <polygon points={facePath(cD, cA, ph)} fill={it.color} opacity="0.78" />
              <polygon points={poly([project(cA.x, cA.y, ph), project(cB.x, cB.y, ph), project(cC.x, cC.y, ph), project(cD.x, cD.y, ph)])} fill={it.color} stroke="rgba(255,255,255,.35)" strokeWidth="0.4" />
              {it.fp.pads.slice(0, 8).map((pad, i) => {
                const [px, py] = project(it.p.x + pad.dx, it.p.y + pad.dy, ph);
                return <circle key={i} className="p3d-pad" cx={px} cy={py} r={Math.max(0.9, 0.55 * zoom)} fill="#E8C87A" stroke="#8a6d2f" strokeWidth="0.15" />;
              })}
            </g>
          );
        })}
        <text className="pcb-ref" x={vWidth - 14} y={vHeight - 14} textAnchor="end">{`${items.length} parts · drag to orbit · wheel to zoom`}</text>
      </svg>
      {comps.length === 0 && <p className="pcb-empty">Nothing to raise yet — place parts on the schematic first.</p>}
    </div>
  );
}
