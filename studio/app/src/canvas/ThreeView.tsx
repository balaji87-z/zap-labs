// P7 3D view — the placed board as an axonometric turntable. Hand-rolled SVG
// projection (no WebGL). It draws the board model (pcb.ts), the same one the
// PCB view and the STL/STEP exports use: the outline at its real thickness,
// the mounting holes, the pads, and each part's body envelope (a box or an
// upright cylinder) at its footprint's height. A part on the bottom hangs
// below the board, where the board hides it from above: when the board has
// one, "View from below" turns the board over about its vertical axis, so the
// bottom face, its pads and its parts are the ones in sight. Drag orbits,
// wheel zooms, and the view refits when the tab opens or the revision changes.
// Ships as a lazy chunk to keep the editor bundle under budget.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { PointerEvent as RPointerEvent } from 'react';
import { listComps, refdesMap } from './model';
import type { Design } from './model';
import { boardOf, layerOfSide, padLayers } from './pcb';
import { flatten } from './outline';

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
  const [under, setUnder] = useState(false);       // the board turned over: seen from below

  const comps = useMemo(() => listComps(design), [design]);
  const board = useMemo(() => boardOf(design, refdesMap(comps)), [design, comps]);
  const items = useMemo(() => board.parts.map((p) => ({
    id: p.id, ref: p.ref, side: p.side, type: p.type, p: { x: p.x, y: p.y }, body: p.body,
    pads: p.pads.map((i) => board.pads[i]), color: familyColor(p.type || p.name),
  })), [board]);
  const bounds = board.outline;
  const below = items.filter((it) => it.side === 'bottom').length;
  const fromBelow = under && below > 0;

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
    const spanX = bounds.maxX - bounds.minX + 8;
    const spanY = bounds.maxY - bounds.minY + 8;
    const fit = Math.min(vWidth / (spanX * 1.15), vHeight / (spanY * 0.85));
    setZoom(Math.max(0.4, Math.min(6, fit)));
  }, [bounds, vWidth, vHeight, dirty]);

  const project = useCallback((wx: number, wy: number, wz: number): [number, number] => {
    // Rotate about the board centre (yaw around Z), then tilt (pitch),
    // then flatten — a true axonometric view, sorted back-to-front.
    // Seen from below the board is turned over about its vertical axis: left
    // and right swap, and what was underneath is on top.
    const cx = (bounds.minX + bounds.maxX) / 2;
    const cy = (bounds.minY + bounds.maxY) / 2;
    const dx = fromBelow ? cx - wx : wx - cx;
    const dy = wy - cy;
    const z = fromBelow ? board.thickness - wz : wz;
    const c = Math.cos(yaw), s = Math.sin(yaw);
    const rx = dx * c - dy * s;
    const ry = dx * s + dy * c;
    const cp = Math.cos(pitch);
    const sx = rx * zoom;
    const sy = ry * zoom * cp - z * zoom;
    return [vWidth / 2 + sx, vHeight / 2 + sy];
  }, [bounds, board.thickness, fromBelow, yaw, pitch, zoom, vWidth, vHeight]);

  const onPointerDown = (e: RPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    // The toolbar's button takes its own click: no orbit.
    if ((e.target as Element).closest('.pcb-tools')) return;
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
  // Attached directly: React's own wheel handler is passive and cannot stop the page scrolling.
  useEffect(() => {
    const el = hostRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      setZoom((z) => Math.max(0.4, Math.min(6, z * (e.deltaY < 0 ? 1.12 : 1 / 1.12))));
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  // Painter's order: back-to-front by rotated depth, then by height.
  const depthKey = useCallback((wx: number, wy: number) => {
    const cx = (bounds.minX + bounds.maxX) / 2;
    const cy = (bounds.minY + bounds.maxY) / 2;
    const dx = fromBelow ? cx - wx : wx - cx, dy = wy - cy;
    return dx * Math.sin(yaw) + dy * Math.cos(yaw);
  }, [bounds, fromBelow, yaw]);

  // The board's true edge: its straight sides, and each arc as the flat sides the STL has.
  const corners: Pt[] = useMemo(() => flatten(board.shape), [board]);
  const H = board.thickness;
  // The face in sight and the one away from the viewer, as heights in the board's own frame.
  const near = fromBelow ? 0 : H;
  const far = fromBelow ? H : 0;
  const nearSide = fromBelow ? 'bottom' : 'top';
  const topFace = corners.map((p) => project(p.x, p.y, near));
  const botFace = corners.map((p) => project(p.x, p.y, far));
  const poly = (pts: Array<[number, number]>) => pts.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
  // A wall of a prism standing on the board, between heights z0 and z1.
  const facePath = (a: Pt, b: Pt, z1: number, z0 = 0): string => {
    const p1 = project(a.x, a.y, z1); const p2 = project(b.x, b.y, z1);
    const p3 = project(b.x, b.y, z0); const p4 = project(a.x, a.y, z0);
    return poly([p1, p2, p3, p4]);
  };
  const ring = (cx: number, cy: number, r: number, n: number): Pt[] =>
    Array.from({ length: n }, (_, k) => ({ x: cx + r * Math.cos((2 * Math.PI * k) / n), y: cy + r * Math.sin((2 * Math.PI * k) / n) }));

  const parts3d = items
    .map((it) => ({ it, depth: depthKey(it.p.x, it.p.y) }))
    .sort((a, b) => a.depth - b.depth);
  // One body: its walls back to front, then the cap that faces the viewer.
  const bodyOf = ({ it }: { it: typeof items[number] }) => {
    const [z0, z1] = it.side === 'bottom' ? [-it.body.height, 0] : [H, H + it.body.height];
    const cap = fromBelow ? z0 : z1;
    const base: Pt[] = it.body.round
      ? ring(it.p.x, it.p.y, it.body.w / 2, 20)
      : [
        { x: it.p.x - it.body.w / 2, y: it.p.y - it.body.h / 2 }, { x: it.p.x + it.body.w / 2, y: it.p.y - it.body.h / 2 },
        { x: it.p.x + it.body.w / 2, y: it.p.y + it.body.h / 2 }, { x: it.p.x - it.body.w / 2, y: it.p.y + it.body.h / 2 },
      ];
    const walls = base
      .map((a, i) => ({ a, b: base[(i + 1) % base.length], i }))
      .sort((u, v) => depthKey((u.a.x + u.b.x) / 2, (u.a.y + u.b.y) / 2) - depthKey((v.a.x + v.b.x) / 2, (v.a.y + v.b.y) / 2));
    return (
      <g key={it.id} className="p3d-part" data-ref={it.ref} data-side={it.side}>
        {walls.map(({ a, b, i }) => (
          <polygon key={i} points={facePath(a, b, z1, z0)} fill={it.color} opacity={i % 2 ? 0.78 : 0.9} />
        ))}
        <polygon points={poly(base.map((q) => project(q.x, q.y, cap)))} fill={it.color} stroke="rgba(255,255,255,.35)" strokeWidth="0.4" />
      </g>
    );
  };

  return (
    <div
      ref={hostRef}
      className="pcb-stage three-stage"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      role="application"
      aria-label="3D board view — drag to rotate, wheel to zoom"
      data-yaw={yaw.toFixed(3)}
      data-view={nearSide}
      data-bottom={below}
    >
      <svg className="pcb-svg" viewBox={`0 0 ${vWidth} ${vHeight}`}>
        {/* board shadow */}
        <polygon className="p3d-shadow" points={poly(botFace)} fill="rgba(0,0,0,.28)" transform="translate(6 10)" />
        {/* the bodies on the far side hang under the board, which covers them */}
        {parts3d.filter(({ it }) => it.side !== nearSide).map(bodyOf)}
        {/* board side walls */}
        {corners
          .map((p, i) => ({ p, q: corners[(i + 1) % corners.length], i }))
          .sort((u, v) => depthKey((u.p.x + u.q.x) / 2, (u.p.y + u.q.y) / 2) - depthKey((v.p.x + v.q.x) / 2, (v.p.y + v.q.y) / 2))
          .map(({ p, q, i }) => <polygon key={i} className="p3d-face" points={facePath(p, q, H)} fill="#0B2E26" stroke="#0E3A2F" strokeWidth="0.6" />)}
        {/* board top */}
        <polygon className="p3d-top" data-shape={board.shape.kind} data-corners={corners.length} points={poly(topFace)} fill="#0E3A2F" stroke="#E8E4D8" strokeWidth="0.5" />
        {board.holes.map((h, i) => (
          <polygon key={`h${i}`} className="p3d-hole" points={poly(ring(h.x, h.y, h.d / 2, 20).map((q) => project(q.x, q.y, near)))} fill="#061A15" />
        ))}
        {/* pads on the board surface, then each body: walls back to front, then its top */}
        {items.flatMap((it) => it.pads).filter((pad) => padLayers(pad, board.layers).includes(layerOfSide(nearSide))).map((pad) => {
          const [px, py] = project(pad.x, pad.y, near);
          return <circle key={`p${pad.index}`} className="p3d-pad" cx={px} cy={py} r={Math.max(0.9, 0.4 * Math.min(pad.w, pad.h) * zoom)} fill="#E8C87A" stroke="#8a6d2f" strokeWidth="0.15" />;
        })}
        {parts3d.filter(({ it }) => it.side === nearSide).map(bodyOf)}
        <text className="pcb-ref" x={vWidth - 14} y={vHeight - 14} textAnchor="end">{`${items.length} parts${below ? `, ${below} on the bottom${fromBelow ? ' · seen from below' : ''}` : ''} · drag to orbit · wheel to zoom`}</text>
      </svg>
      {below > 0 && (
        <div className="pcb-top">
          <div className="pcb-tools" role="toolbar" aria-label="3D view tools">
            <button type="button" className="pcb-tool" data-tool="under" aria-pressed={fromBelow} onClick={() => setUnder(!under)} title="Turn the board over to see the parts on its bottom side">
              View from below
            </button>
          </div>
        </div>
      )}
      {comps.length === 0 && <p className="pcb-empty">Nothing to raise yet — place parts on the schematic first.</p>}
    </div>
  );
}
