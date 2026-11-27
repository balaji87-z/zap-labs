// P4b canvas interaction engine — spec §10.3: floating tool pill on the
// canvas's left edge (Select/Wire/Place/Comment/Measure/Text, active tool
// accent-highlighted, Esc → Select), wheel + pinch zoom with the bottom-right
// zoom control (Zoom in/out/Fit/Real size 1:1 + live percent), pan via
// space-drag / middle-drag / two-finger, click + Shift + directional marquee
// selection (right = window, left = crossing; Alt forces crossing), relative
// snapping with green guides + copper diamond (§9.4), hover net highlight,
// cross-probe pulse scaffold (§9.5), right-click AI context menu (§10.9) and
// the §10.20 a11y summary (role=application, instructions, live counts).
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { MouseEvent as RMouseEvent, PointerEvent as RPointerEvent } from 'react';
import {
  alignPart, bboxOf, GRID, hitPart, listComments, listComps, listNets, listTexts, listWires,
  MAX_K, MIN_K, netsTouching, newId, PART_H, PART_W, refdesMap, snapGrid, UNIT,
} from './model';
import type { CComp, CWire, Design, Guide } from './model';
import { netRoutes, pinNamesByComp } from './netroute';
import { SYMBOLS, symbolFor, pinLayout, wireSplinePath } from '../../../site/js/viewer/schematic.mjs';
import type { SymPin } from '../../../site/js/viewer/schematic.mjs';
import { crossProbe, onCrossProbe } from './crossprobe';
import { onPlace, onSelect, selectFrom } from '../selectbus';
import { ledGlowFor, ledBloom, ledBrightness } from './partstate';
import { fmtV, roleOf } from './solver';
import type { PartSimState } from './simstore';
import type { PlaceSpec } from '../selectbus';
import ContextMenu from './ContextMenu';
import Dialog from '../components/Dialog';

type Tool = 'select' | 'wire' | 'place' | 'comment' | 'measure' | 'text' | 'pan';
interface View { x: number; y: number; k: number }

type Gesture =
  | { kind: 'pan'; sx: number; sy: number; vx: number; vy: number }
  | { kind: 'marquee'; x0: number; y0: number; baseline: string[]; add: boolean }
  | { kind: 'move'; w0: { x: number; y: number }; orig: Map<string, { x: number; y: number }>; moved: boolean }
  | { kind: 'bend'; id: string; index: number; moved: boolean }
  | { kind: 'measure'; a: { x: number; y: number } }
  | null;

interface Props {
  projectId: string;
  design: Design;
  snap: boolean;
  readOnly: boolean;
  // P7c §10.13 — layer state derived from the stackup. Absent = the legacy
  // behaviour: every layer visible, nothing locked, no layer stamped on new
  // objects.
  hiddenLayers?: ReadonlySet<string>;
  lockedLayers?: ReadonlySet<string>;
  activeLayer?: string;
  onCoords: (x: number, y: number) => void;
  onZoom: (pct: number) => void;
  onPrompt: (prompt: string) => void;
  onChange: (next: Design) => void;
  // P10c §5.1/§3.2 — the Run lifecycle: structural edits freeze (the button
  // becomes a live control), solved states render as overlays on the parts.
  running?: boolean;
  paused?: boolean;
  simStates?: Record<string, PartSimState>;
  simVolts?: Record<string, number>;          // net name → solved volts (probe)
  // P15 §7 — the MCU's live pin levels (`${partId}|${pinId}` → 'hi'/'lo'):
  // a driven pin's dot takes its rail colour while a program runs.
  pinLevels?: Record<string, 'hi' | 'lo'>;
  onToggleControl?: (id: string) => void;
}

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const trunc = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const toWorld = (v: View, sx: number, sy: number) => ({ x: (sx - v.x) / v.k, y: (sy - v.y) / v.k });
const zoomAround = (v: View, f: number, sx: number, sy: number): View => {
  const k = clamp(v.k * f, MIN_K, MAX_K);
  const w = toWorld(v, sx, sy);
  return { k, x: sx - w.x * k, y: sy - w.y * k };
};

const TOOL_BTN: Array<{ tool: Tool; key: string; label: string; icon: React.ReactNode }> = [
  { tool: 'select', key: 'V', label: 'Select', icon: <><path d="M5 3l14 8-6 1.6L10.6 19z" /></> },
  { tool: 'pan', key: 'H', label: 'Pan', icon: <><path d="M18 11V8a2 2 0 0 0-4 0v3m0-4V5a2 2 0 0 0-4 0v4m0-1.5A2 2 0 0 0 8 7.5V13m-2-3.5a1.9 1.9 0 0 0-2 1.9V15a6.5 6.5 0 0 0 13 0v-1.5" /></> },
  { tool: 'wire', key: 'W', label: 'Wire', icon: <><path d="M4 18h6l6-12h4" /><circle cx="4" cy="18" r="1.6" /><circle cx="20" cy="6" r="1.6" /></> },
  { tool: 'place', key: 'P', label: 'Place part', icon: <><rect x="5" y="7" width="14" height="10" rx="2" /><path d="M2 12h3m14 0h3" /></> },
  { tool: 'comment', key: 'C', label: 'Comment', icon: <><path d="M20 12a7 7 0 0 1-7 7H6l-2 2v-9a7 7 0 0 1 7-7h2a7 7 0 0 1 7 7z" /></> },
  { tool: 'measure', key: 'M', label: 'Measure', icon: <><path d="M3 15L15 3l6 6L9 21z" /><path d="M7 11l2 2m2-6l2 2m2-6l2 2" /></> },
  { tool: 'text', key: 'T', label: 'Text', icon: <><path d="M5 6V4h14v2M12 4v16M9 20h6" /></> },
];

function CanvasStage({
  projectId, design, snap, readOnly, hiddenLayers, lockedLayers, activeLayer,
  onCoords, onZoom, onPrompt, onChange, running, paused, simStates, simVolts, pinLevels, onToggleControl,
}: Props) {
  const stageRef = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const viewRef = useRef<View>({ x: 0, y: 0, k: 1 });
  const gestureRef = useRef<Gesture>(null);
  const pointersRef = useRef(new Map<number, { x: number; y: number }>());
  const pinchRef = useRef<{ mx: number; my: number; d: number; v: View } | null>(null);
  const hoverRef = useRef(false);
  const fitRef = useRef<() => void>(() => {});

  const [view, setView] = useState<View>({ x: 0, y: 0, k: 1 });
  const [tool, setToolState] = useState<Tool>('select');
  const [sel, setSel] = useState<string[]>([]);
  const [hot, setHot] = useState<{ comp: string | null; net: string | null; wire: string | null }>({ comp: null, net: null, wire: null });
  const [selWire, setSelWire] = useState<string | null>(null);
  const [wireDrag, setWireDrag] = useState<{ id: string; index: number; x: number; y: number } | null>(null);
  const [marquee, setMarquee] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null);
  const [dragPos, setDragPos] = useState<Map<string, { x: number; y: number }> | null>(null);
  const [guides, setGuides] = useState<Guide[]>([]);
  const [snapPt, setSnapPt] = useState<{ x: number; y: number } | null>(null);
  const [wirePts, setWirePts] = useState<number[]>([]);
  const [wireCur, setWireCur] = useState<{ x: number; y: number } | null>(null);
  const [measure, setMeasure] = useState<{ a: { x: number; y: number }; b: { x: number; y: number } } | null>(null);
  const [ghost, setGhost] = useState<{ x: number; y: number } | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; part: CComp | null; world: { x: number; y: number } } | null>(null);
  const [dlg, setDlg] = useState<null | { kind: 'comment' | 'text'; id?: string; x?: number; y?: number; text: string }>(null);
  const [space, setSpace] = useState(false);
  const [panning, setPanning] = useState(false);
  const [hovered, setHovered] = useState(false);
  const [pulse, setPulse] = useState<string[]>([]);
  const pulseTimer = useRef<number | undefined>(undefined);

  const viewSetter = useCallback((v: View | ((p: View) => View)) => {
    const next = typeof v === 'function' ? v(viewRef.current) : v;
    viewRef.current = next;
    setView(next);
  }, []);
  const setTool = useCallback((t: Tool) => {
    setToolState(t);
    setWirePts([]); setWireCur(null); setGuides([]); setSnapPt(null); setMeasure(null); setGhost(null);
  }, []);

  // Layer state (P7c): hidden layers neither render nor take hits; locked
  // layers render but refuse selection/editing. Objects with no layer act
  // as 'top'. Wires/texts stay unfiltered in the lists below because those
  // doubles are the persistence source — filtering happens per call site.
  const layerVis = (l?: string) => !hiddenLayers || !hiddenLayers.has(l || 'top');
  const layerLock = (l?: string) => !!lockedLayers && lockedLayers.has(l || 'top');

  const compsL = listComps(design);
  const netsL = listNets(design);
  const wiresL = listWires(design);
  const commentsL = listComments(design);
  const textsL = listTexts(design);
  const refdes = useMemo(() => refdesMap(compsL), [design]); // eslint-disable-line react-hooks/exhaustive-deps
  const netGeo = useMemo(() => netRoutes(design), [design]);
  const pinNames = useMemo(() => pinNamesByComp(design), [design]);
  // P15 §7 — pin 1 of each part (the first pin its nets name) gets the square
  // pin-1 marker, the way a footprint's silkscreen marks it.
  const pin1 = useMemo(() => {
    const m = new Map<string, string>();
    for (const c of compsL) m.set(c.id, (pinNames.get(c.id) || [])[0] || '');
    return m;
  }, [design, pinNames]); // eslint-disable-line react-hooks/exhaustive-deps
  const hiddenNetIds = useMemo(() => new Set(netsL.filter((n) => n.hidden).map((n) => n.id)), [design]);

  const local = (e: { clientX: number; clientY: number }) => {
    const r = stageRef.current!.getBoundingClientRect();
    return { sx: e.clientX - r.left, sy: e.clientY - r.top };
  };

  // ── View: fit / zoom ────────────────────────────────────────────────────
  const fit = useCallback(() => {
    const el = stageRef.current;
    if (!el) return;
    const cw = el.clientWidth;
    const ch = el.clientHeight;
    const bb = bboxOf(design);
    if (!bb) { viewSetter({ x: cw / 2 - 400, y: ch / 2 - 300, k: 1 }); return; }
    const bw = Math.max(bb.maxX - bb.minX, GRID * 4);
    const bh = Math.max(bb.maxY - bb.minY, GRID * 4);
    const k = clamp(Math.min((cw - 160) / bw, (ch - 140) / bh), MIN_K, 2);
    viewSetter({ k, x: cw / 2 - ((bb.minX + bb.maxX) / 2) * k, y: ch / 2 - ((bb.minY + bb.maxY) / 2) * k });
  }, [design, viewSetter]);
  fitRef.current = fit;

  useEffect(() => {
    const id = requestAnimationFrame(() => fitRef.current());
    return () => cancelAnimationFrame(id);
  }, [projectId]);

  useEffect(() => { onZoom(Math.round(view.k * 100)); }, [view.k, onZoom]);

  // Native non-passive wheel: zoom at the cursor (pinch arrives as ctrl+wheel).
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = el.getBoundingClientRect();
      const dy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaMode === 2 ? e.deltaY * 100 : e.deltaY;
      const factor = Math.exp(-dy * (e.ctrlKey ? 0.01 : 0.0016));
      viewSetter((v) => zoomAround(v, factor, e.clientX - r.left, e.clientY - r.top));
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [viewSetter]);

  const zoomCenter = useCallback((f: number) => {
    const el = stageRef.current;
    if (!el) return;
    viewSetter((v) => zoomAround(v, f, el.clientWidth / 2, el.clientHeight / 2));
  }, [viewSetter]);
  const realSize = useCallback(() => {
    const el = stageRef.current;
    if (!el) return;
    const v = viewRef.current;
    const w = toWorld(v, el.clientWidth / 2, el.clientHeight / 2);
    viewSetter({ k: 1, x: el.clientWidth / 2 - w.x, y: el.clientHeight / 2 - w.y });
  }, [viewSetter]);

  // ── Cross-probe + selection pulse (600 ms, §9.5) ────────────────────────
  const prevSel = useRef<string[]>([]);
  useEffect(() => {
    const added = sel.filter((id) => !prevSel.current.includes(id));
    prevSel.current = sel;
    if (!added.length) return;
    setPulse(added);
    crossProbe(added[added.length - 1]);
    window.clearTimeout(pulseTimer.current);
    pulseTimer.current = window.setTimeout(() => setPulse([]), 600);
    return () => window.clearTimeout(pulseTimer.current);
  }, [sel]);
  useEffect(() => onCrossProbe((id) => {
    if (!id || !listComps(design).some((c) => c.id === id)) return;
    setPulse([id]);
    window.clearTimeout(pulseTimer.current);
    pulseTimer.current = window.setTimeout(() => setPulse([]), 600);
  }), [design]);

  // ── Objects/Inspector/Library selection sync (P4c) ──────────────────────
  // The canvas echoes every selection change with source 'canvas'; panels
  // dispatch 'panel' events that we apply here, so the canvas stays the one
  // source of truth for what is selected.
  const readOnlyRef = useRef(readOnly);
  readOnlyRef.current = readOnly;
  useEffect(() => onSelect((d) => {
    if (d.source !== 'panel') return;
    setSel(d.ids);
    if (d.focus && d.ids.length) focusRef.current(d.ids);
  }), []); // eslint-disable-line react-hooks/exhaustive-deps

  // Centre the view on the given objects (Checks "focus" from P4d, tree Enter).
  const focusRef = useRef<(ids: string[]) => void>(() => {});
  function focusSel(ids: string[]) {
    const el = stageRef.current;
    const target = listComps(design).find((c) => ids.includes(c.id));
    if (!el || !target) return;
    const v = viewRef.current;
    viewSetter({ ...v, x: el.clientWidth / 2 - target.x * v.k, y: el.clientHeight / 2 - target.y * v.k });
    setPulse(ids);
    window.clearTimeout(pulseTimer.current);
    pulseTimer.current = window.setTimeout(() => setPulse([]), 600);
  }
  focusRef.current = focusSel;

  // Echo selection outward (all changes — including clears and replaces).
  useEffect(() => { selectFrom(sel, 'canvas'); }, [sel]);

  // Library/quick-add → canvas place requests, dropped parts, at view centre
  // or the drop point.
  const placeRef = useRef<(spec: PlaceSpec, pos?: { x: number; y: number }) => void>(() => {});
  placeRef.current = (spec, pos) => {
    if (readOnlyRef.current) return;
    const el = stageRef.current;
    const v = viewRef.current;
    const raw = pos ?? toWorld(v, el ? el.clientWidth / 2 : 0, el ? el.clientHeight / 2 : 0);
    const p = snap ? { x: snapGrid(raw.x), y: snapGrid(raw.y) } : raw;
    const comp: CComp = {
      id: newId('comp'),
      type: spec.type || 'generic',
      name: spec.name || `Component ${compsL.length + 1}`,
      x: p.x, y: p.y, rotation: 0,
      ...(spec.value ? { value: spec.value } : {}),
      ...(spec.footprint ? { footprint: spec.footprint } : {}),
      ...(spec.partNumber ? { partNumber: spec.partNumber } : {}),
      ...(spec.manufacturer ? { manufacturer: spec.manufacturer } : {}),
      ...(spec.datasheet ? { datasheet: spec.datasheet } : {}),
    };
    onChange({ ...design, components: [...compsL, comp] });
    setSel([comp.id]);
  };
  useEffect(() => onPlace((spec) => placeRef.current(spec)), []);

  // ── a11y summary (§10.20): counts + what's selected, announced live ─────
  const summary = useMemo(() => {
    const s = sel.map((id) => refdes.get(id)).filter(Boolean);
    return `Canvas: ${compsL.length} part${compsL.length === 1 ? '' : 's'}, `
      + `${netsL.length} net${netsL.length === 1 ? '' : 's'}, `
      + `${wiresL.length} wire${wiresL.length === 1 ? '' : 's'}`
      + (s.length ? ` — ${s.length} selected: ${s.join(', ')}` : ' — nothing selected');
  }, [design, sel, refdes]); // eslint-disable-line react-hooks/exhaustive-deps

  // ── Mutations ───────────────────────────────────────────────────────────
  const deleteSel = useCallback(() => {
    const comps2 = listComps(design).filter((c) => !sel.includes(c.id));
    const ids = new Set(comps2.map((c) => c.id));
    const nets2 = listNets(design)
      .map((n) => ({ ...n, connections: n.connections.filter((cn) => ids.has(cn.componentId)) }))
      .filter((n) => n.connections.length > 0);
    onChange({ ...design, components: comps2, nets: nets2 });
    setSel([]);
  }, [design, sel, onChange]);

  const nudge = useCallback((dx: number, dy: number) => {
    const moving = new Set(sel);
    onChange({
      ...design,
      components: listComps(design).map((c) => (moving.has(c.id) && !c.locked ? { ...c, x: c.x + dx, y: c.y + dy } : c)),
    });
  }, [design, sel, onChange]);

  const finishWire = useCallback(() => {
    if (wirePts.length >= 4) {
      onChange({ ...design, wires: [...listWires(design), { id: newId('wire'), points: wirePts, ...(activeLayer ? { layer: activeLayer } : {}) }] });
    }
    setWirePts([]); setWireCur(null); setSnapPt(null);
  }, [design, wirePts, activeLayer, onChange]);

  // Wire bending (P5c-2): double-click a wire (or the selected one) inserts a
  // bend point on the nearest segment; Alt-click a handle removes one.
  const insertBend = useCallback((w: { x: number; y: number }) => {
    if (readOnly) return;
    const target = (selWire && wiresL.find((x) => x.id === selWire))
      || hitWire(wiresL, w, 12 / viewRef.current.k);
    if (!target) return;
    if (layerLock(target.layer) || !layerVis(target.layer)) return;   // P7c: locked/hidden layer
    const pts = wirePtsOf(target);
    if (pts.length < 2) return;
    let best = { i: 1, dist: Infinity, pt: { x: 0, y: 0 } };
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1]; const b = pts[i];
      const dx = b.x - a.x; const dy = b.y - a.y;
      const len2 = dx * dx + dy * dy || 1;
      let t = ((w.x - a.x) * dx + (w.y - a.y) * dy) / len2;
      t = Math.max(0, Math.min(1, t));
      const pt = { x: a.x + t * dx, y: a.y + t * dy };
      const dist = Math.hypot(w.x - pt.x, w.y - pt.y);
      if (dist < best.dist) best = { i, dist, pt };
    }
    const inserted = snap ? { x: snapGrid(best.pt.x), y: snapGrid(best.pt.y) } : best.pt;
    const next = [...pts.slice(0, best.i), inserted, ...pts.slice(best.i)];
    setSelWire(target.id);
    setSel([]);
    onChange({ ...design, wires: wiresL.map((x) => (x.id === target.id ? { ...x, points: flatPts(next) } : x)) });
  }, [readOnly, selWire, wiresL, snap, design, onChange]);

  const snapWire = useCallback((w: { x: number; y: number }) => {
    const th = 16 / viewRef.current.k;
    let best: CComp | null = null;
    let bd = th;
    for (const c of listComps(design)) {
      const d = Math.hypot(w.x - c.x, w.y - c.y);
      if (d < bd) { bd = d; best = c; }
    }
    if (best) { setSnapPt({ x: best.x, y: best.y }); return { x: best.x, y: best.y }; }
    setSnapPt(null);
    return snap ? { x: snapGrid(w.x), y: snapGrid(w.y) } : w;
  }, [design, snap]);

  // ── Pointer gestures ────────────────────────────────────────────────────
  const onPointerDown = (e: RPointerEvent<HTMLDivElement>) => {
    if (e.button === 2) return;                       // contextmenu path
    if (dlg || menu) return;                          // dialog/menu owns this click (no stage gesture)
    const el = stageRef.current;
    if (!el) return;
    el.setPointerCapture(e.pointerId);
    pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointersRef.current.size >= 2) {              // second finger → pinch
      gestureRef.current = null;
      setPanning(false);
      setMarquee(null); setDragPos(null); setGuides([]); setSnapPt(null); setMeasure(null);
      const pts = Array.from(pointersRef.current.values());
      const r = el.getBoundingClientRect();
      const mx = (pts[0].x + pts[1].x) / 2 - r.left;
      const my = (pts[0].y + pts[1].y) / 2 - r.top;
      pinchRef.current = { mx, my, d: Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y) || 1, v: viewRef.current };
      return;
    }
    if (pinchRef.current) return;

    const { sx, sy } = local(e);
    const w = toWorld(viewRef.current, sx, sy);
    svgRef.current?.focus({ preventScroll: true });

    if (e.button === 1 || space || tool === 'pan') {
      const v = viewRef.current;
      gestureRef.current = { kind: 'pan', sx, sy, vx: v.x, vy: v.y };
      setPanning(true);
      return;
    }
    if (e.button !== 0) return;

    switch (tool) {
      case 'select': {
        const pin = commentsL.find((c) => !c.hidden && Math.hypot(w.x - c.x, w.y - c.y) < 14 / viewRef.current.k);
        if (pin) { setDlg({ kind: 'comment', id: pin.id, text: pin.text }); return; }
        const p = hitPart(design, w.x, w.y);
        if (p) {
          // P10c §5.2: while Running the canvas is structurally frozen — a
          // button part is a live control (press toggles, no drag).
          if (running) {
            if (roleOf(p) === 'switch') onToggleControl?.(p.id);
            return;
          }
          if (e.shiftKey) {
            setSel((s) => (s.includes(p.id) ? s.filter((id) => id !== p.id) : [...s, p.id]));
            return;
          }
          const movement = sel.includes(p.id) ? sel.filter((id) => !listComps(design).find((c) => c.id === id)?.locked) : [p.id];
          if (!sel.includes(p.id)) setSel([p.id]);
          if (!readOnly && !p.locked) {
            const orig = new Map<string, { x: number; y: number }>();
            for (const c of listComps(design)) if (movement.includes(c.id) && !c.locked) orig.set(c.id, { x: c.x, y: c.y });
            if (orig.size) gestureRef.current = { kind: 'move', w0: w, orig, moved: false };
          }
          return;
        }
        // Wire bending (P5c-2): bend handles win over the wire body.
        if (selWire) {
          const wire = wiresL.find((x) => x.id === selWire);
          // P7c: a wire whose layer just got hidden or locked can't be bent.
          if (wire && layerVis(wire.layer) && !layerLock(wire.layer)) {
            const wpts = wirePtsOf(wire);
            const bi = wpts.findIndex((pt) => Math.hypot(w.x - pt.x, w.y - pt.y) < 10 / viewRef.current.k);
            if (bi >= 0) {
              if (e.altKey && wpts.length > 2) {
                const next = wpts.filter((_, i) => i !== bi);
                onChange({ ...design, wires: wiresL.map((x) => (x.id === selWire ? { ...x, points: flatPts(next) } : x)) });
                return;
              }
              if (!readOnly) {
                gestureRef.current = { kind: 'bend', id: selWire, index: bi, moved: false };
                setWireDrag({ id: selWire, index: bi, x: wpts[bi].x, y: wpts[bi].y });
                return;
              }
            }
          }
        }
        const hitW = hitWire(wiresL, w, 8 / viewRef.current.k);
        if (hitW && layerVis(hitW.layer)) {
          if (layerLock(hitW.layer)) return;   // locked layer: consume, don't select
          setSelWire(hitW.id);
          setSel([]);
          return;
        }
        if (selWire) setSelWire(null);
        gestureRef.current = { kind: 'marquee', x0: sx, y0: sy, baseline: sel, add: e.shiftKey };
        setMarquee({ x0: sx, y0: sy, x1: sx, y1: sy });
        return;
      }
      case 'wire': {
        if (readOnly) return;
        const p = snapWire(w);
        setWirePts((pts) => [...pts, p.x, p.y]);
        setWireCur(p);
        return;
      }
      case 'place': {
        if (readOnly) return;
        const pos = snap ? { x: snapGrid(w.x), y: snapGrid(w.y) } : w;
        const comp = { id: newId('comp'), type: 'generic', name: `Component ${compsL.length + 1}`, x: pos.x, y: pos.y, rotation: 0 };
        onChange({ ...design, components: [...compsL, comp] });
        setSel([comp.id]);
        return;
      }
      case 'comment': {
        if (readOnly) return;
        const pos = snap ? { x: snapGrid(w.x), y: snapGrid(w.y) } : w;
        setDlg({ kind: 'comment', x: pos.x, y: pos.y, text: '' });
        return;
      }
      case 'measure': {
        gestureRef.current = { kind: 'measure', a: w };
        setMeasure({ a: w, b: w });
        return;
      }
      case 'text': {
        if (readOnly) return;
        const hitT = textsL.find((t) => layerVis(t.layer) && !layerLock(t.layer) && Math.hypot(w.x - t.x, w.y - t.y) < 24 / viewRef.current.k);
        if (hitT) { setDlg({ kind: 'text', id: hitT.id, text: hitT.text }); return; }
        const pos = snap ? { x: snapGrid(w.x), y: snapGrid(w.y) } : w;
        setDlg({ kind: 'text', x: pos.x, y: pos.y, text: '' });
        return;
      }
    }
  };

  const onPointerMove = (e: RPointerEvent<HTMLDivElement>) => {
    if (pointersRef.current.has(e.pointerId)) pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const el = stageRef.current;
    if (!el) return;
    const { sx, sy } = local(e);
    const v = viewRef.current;
    const w = toWorld(v, sx, sy);
    onCoords(w.x / UNIT, w.y / UNIT);

    // Two-finger pan + pinch zoom (snapshot-relative so it stays stable).
    if (pointersRef.current.size >= 2 && pinchRef.current) {
      const pts = Array.from(pointersRef.current.values());
      const mx = (pts[0].x + pts[1].x) / 2 - el.getBoundingClientRect().left;
      const my = (pts[0].y + pts[1].y) / 2 - el.getBoundingClientRect().top;
      const d = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y) || 1;
      const p = pinchRef.current;
      const panned: View = { ...p.v, x: p.v.x + (mx - p.mx), y: p.v.y + (my - p.my) };
      const k = clamp(p.v.k * (d / p.d), MIN_K, MAX_K);
      const ww = toWorld(panned, mx, my);
      viewSetter({ k, x: mx - ww.x * k, y: my - ww.y * k });
      return;
    }

    const g = gestureRef.current;
    if (g?.kind === 'pan') { viewSetter({ x: g.vx + (sx - g.sx), y: g.vy + (sy - g.sy), k: v.k }); return; }
    if (g?.kind === 'marquee') { setMarquee({ x0: g.x0, y0: g.y0, x1: sx, y1: sy }); return; }
    if (g?.kind === 'measure') { setMeasure({ a: g.a, b: w }); return; }
    if (g?.kind === 'bend') {
      const pos = snap ? { x: snapGrid(w.x), y: snapGrid(w.y) } : w;
      if (!g.moved && Math.hypot(pos.x - wireDrag!.x, pos.y - wireDrag!.y) * v.k > 2) g.moved = true;
      if (g.moved) setWireDrag({ id: g.id, index: g.index, x: pos.x, y: pos.y });
      return;
    }
    if (g?.kind === 'move') {
      const dw = { x: w.x - g.w0.x, y: w.y - g.w0.y };
      if (!g.moved && Math.hypot(dw.x, dw.y) * v.k > 3) g.moved = true;
      if (!g.moved) return;
      const all = listComps(design);
      const moving = all.filter((c) => g.orig.has(c.id));
      const others = all.filter((c) => !g.orig.has(c.id));
      const next = new Map<string, { x: number; y: number }>();
      let gGuides: Guide[] = [];
      let snapped = false;
      if (moving.length === 1) {
        const raw = { x: g.orig.get(moving[0].id)!.x + dw.x, y: g.orig.get(moving[0].id)!.y + dw.y };
        const a = alignPart(raw, others, 7 / v.k, snap);
        next.set(moving[0].id, { x: a.x, y: a.y });
        gGuides = a.guides;
        snapped = a.snapped;
      } else {
        for (const c of moving) {
          const raw = { x: g.orig.get(c.id)!.x + dw.x, y: g.orig.get(c.id)!.y + dw.y };
          next.set(c.id, snap ? { x: snapGrid(raw.x), y: snapGrid(raw.y) } : raw);
        }
      }
      setDragPos(next);
      setGuides(gGuides);
      setSnapPt(snapped && moving.length === 1 ? { x: next.get(moving[0].id)!.x, y: next.get(moving[0].id)!.y } : null);
      return;
    }

    // No gesture: tool cursor state + hover highlight.
    if (tool === 'place') setGhost(snap ? { x: snapGrid(w.x), y: snapGrid(w.y) } : w);
    else if (ghost) setGhost(null);
    if (tool === 'wire' && wirePts.length) setWireCur(snapWire(w));
    else if (wireCur) setWireCur(null);
    if (tool === 'select' && !space) {
      const p = hitPart(design, w.x, w.y);
      if (p) {
        if (hot.comp !== p.id || hot.net || hot.wire) setHot({ comp: p.id, net: null, wire: null });
        return;
      }
      const th = 8 / v.k;
      const hitW = hitWire(wiresL, w, th);
      if (hitW && layerVis(hitW.layer)) {
        if (hot.wire !== hitW.id || hot.comp || hot.net) setHot({ comp: null, net: null, wire: hitW.id });
        return;
      }
      let netId: string | null = null;
      for (const n of netGeo) {
        if (hiddenNetIds.has(n.id)) continue;
        if (n.segs.some((s) => distToSeg(w, s) < th)) { netId = n.id; break; }
      }
      if (hot.comp !== null || hot.net !== netId || hot.wire) setHot({ comp: null, net: netId, wire: null });
    } else if (hot.comp || hot.net || hot.wire) setHot({ comp: null, net: null, wire: null });
  };

  const endGesture = (e: RPointerEvent<HTMLDivElement>) => {
    pointersRef.current.delete(e.pointerId);
    if (pointersRef.current.size < 2) pinchRef.current = null;
    const g = gestureRef.current;
    gestureRef.current = null;
    if (!g) return;
    if (g.kind === 'pan') { setPanning(false); return; }
    if (g.kind === 'marquee') {
      const el = stageRef.current!;
      const r = el.getBoundingClientRect();
      const { sx, sy } = { sx: e.clientX - r.left, sy: e.clientY - r.top };
      const v = viewRef.current;
      const a = toWorld(v, g.x0, g.y0);
      const b = toWorld(v, sx, sy);
      const minX = Math.min(a.x, b.x); const maxX = Math.max(a.x, b.x);
      const minY = Math.min(a.y, b.y); const maxY = Math.max(a.y, b.y);
      const crossing = sx < g.x0 || e.altKey;   // leftward drag = crossing mode
      const hits = listComps(design).filter((c) => {
        if (c.hidden) return false;   // hidden parts are not canvas-selectable
        const inside = c.x - PART_W / 2 >= minX && c.x + PART_W / 2 <= maxX
          && c.y - PART_H / 2 >= minY && c.y + PART_H / 2 <= maxY;
        const overlap = c.x + PART_W / 2 > minX && c.x - PART_W / 2 < maxX
          && c.y + PART_H / 2 > minY && c.y - PART_H / 2 < maxY;
        return crossing ? overlap : inside;
      }).map((c) => c.id);
      const base = g.add ? g.baseline : [];
      setSel(Array.from(new Set([...base, ...hits])));
      setMarquee(null);
      return;
    }
    if (g.kind === 'move') {
      if (g.moved && dragPos) {
        const ids = g.orig;
        onChange({
          ...design,
          components: listComps(design).map((c) => {
            const p = dragPos.get(c.id);
            return p && ids.has(c.id) ? { ...c, x: p.x, y: p.y } : c;
          }),
        });
      }
      setDragPos(null); setGuides([]); setSnapPt(null);
      return;
    }
    if (g.kind === 'bend') {
      if (g.moved && wireDrag) {
        const wire = wiresL.find((x) => x.id === g.id);
        const pts = wirePtsOf(wire);
        pts[g.index] = { x: wireDrag.x, y: wireDrag.y };
        onChange({ ...design, wires: wiresL.map((x) => (x.id === g.id ? { ...x, points: flatPts(pts) } : x)) });
      }
      setWireDrag(null);
      return;
    }
    if (g.kind === 'measure') {
      if (measure && Math.hypot(measure.b.x - measure.a.x, measure.b.y - measure.a.y) < 3 / viewRef.current.k) {
        setMeasure(null);
      }
    }
  };

  const onContextMenu = (e: RMouseEvent<HTMLDivElement>) => {
    e.preventDefault();
    if (dlg) return;                                  // the dialog (and its scrim) owns the pointer
    if (wirePts.length) { setWirePts([]); setWireCur(null); setSnapPt(null); return; }
    if (measure) { setMeasure(null); return; }
    const { sx, sy } = local(e);
    const w = toWorld(viewRef.current, sx, sy);
    const p = hitPart(design, w.x, w.y);
    if (p && !sel.includes(p.id)) setSel([p.id]);
    setMenu({ x: e.clientX, y: e.clientY, part: p, world: w });
  };

  // ── Keyboard (stage hover/focus only; inputs and dialogs stay out) ──────
  useEffect(() => {
    const typing = (t: EventTarget | null) => {
      const el = t as HTMLElement | null;
      return !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable);
    };
    const active = () => {
      const svg = svgRef.current;
      return hoverRef.current || (!!svg && document.activeElement === svg);
    };
    const onKey = (e: KeyboardEvent) => {
      if (typing(e.target) || dlg) return;
      if (!active()) return;
      if (e.key === 'Escape') {
        if (menu) { setMenu(null); return; }
        if (wirePts.length) { setWirePts([]); setWireCur(null); setSnapPt(null); return; }
        if (measure) { setMeasure(null); return; }
        if (selWire) { setSelWire(null); setWireDrag(null); return; }
        setTool('select');
        return;
      }
      if (e.metaKey || e.ctrlKey) {
        if (e.key === '+' || e.key === '=') { e.preventDefault(); zoomCenter(1.25); }
        else if (e.key === '-' || e.key === '_') { e.preventDefault(); zoomCenter(0.8); }
        return;
      }
      if (menu) return;
      if (e.key === ' ') { e.preventDefault(); setSpace(true); return; }
      if (e.key === '0') { fit(); return; }
      if (e.key === '1') { realSize(); return; }
      if (e.key === 'Enter' && wirePts.length) { finishWire(); return; }
      if (e.key === 'Delete' || e.key === 'Backspace') {
        if (readOnly || !sel.length) return;
        e.preventDefault();
        deleteSel();
        return;
      }
      if (e.key.startsWith('Arrow')) {
        if (readOnly || !sel.length) return;
        e.preventDefault();
        const step = GRID * (e.shiftKey ? 10 : 1);
        const dx = e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0;
        const dy = e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0;
        nudge(dx, dy);
        return;
      }
      if (e.altKey) return;
      const map: Record<string, Tool> = { v: 'select', h: 'pan', w: 'wire', p: 'place', c: 'comment', m: 'measure', t: 'text' };
      const next = map[e.key.toLowerCase()];
      if (next) setTool(readOnly && next !== 'select' ? 'select' : next);
    };
    const onKeyUp = (e: KeyboardEvent) => { if (e.key === ' ') setSpace(false); };
    window.addEventListener('keydown', onKey);
    window.addEventListener('keyup', onKeyUp);
    return () => { window.removeEventListener('keydown', onKey); window.removeEventListener('keyup', onKeyUp); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tool, sel, menu, dlg, wirePts, measure, readOnly, fit, zoomCenter, realSize, finishWire, deleteSel, nudge, setTool]);

  // ── Derived render data ─────────────────────────────────────────────────
  const hotNetIds = useMemo(() => {
    if (hot.comp) return new Set(netsTouching(design, hot.comp));
    if (hot.net) return new Set([hot.net]);
    return new Set<string>();
  }, [hot, design]);
  const hotLabel = useMemo(() => {
    const first = hot.comp
      ? netGeo.find((n) => hotNetIds.has(n.id))
      : netGeo.find((n) => n.id === hot.net);
    return first && first.mid ? first : null;
  }, [hot, netGeo, hotNetIds]);
  const empty = compsL.length === 0 && wiresL.length === 0;
  const crossingMarquee = marquee ? marquee.x1 < marquee.x0 : false;
  const k = view.k;

  const saveDlg = () => {
    if (!dlg) return;
    if (dlg.kind === 'comment') {
      if (dlg.id) {
        onChange({ ...design, comments: commentsL.map((c) => (c.id === dlg.id ? { ...c, text: dlg.text } : c)) });
      } else {
        onChange({ ...design, comments: [...commentsL, { id: newId('cm'), x: dlg.x!, y: dlg.y!, text: dlg.text }] });
      }
    } else if (dlg.id) {
      onChange({ ...design, texts: textsL.map((t) => (t.id === dlg.id ? { ...t, text: dlg.text } : t)) });
    } else {
      onChange({ ...design, texts: [...textsL, { id: newId('tx'), x: dlg.x!, y: dlg.y!, text: dlg.text, ...(activeLayer ? { layer: activeLayer } : {}) }] });
    }
    setDlg(null);
  };
  const delDlg = () => {
    if (!dlg) return;
    if (dlg.kind === 'comment') onChange({ ...design, comments: commentsL.filter((c) => c.id !== dlg.id) });
    else onChange({ ...design, texts: textsL.filter((t) => t.id !== dlg.id) });
    setDlg(null);
  };

  return (
    <div
      ref={stageRef}
      className={`stage tool-${tool}${space ? ' is-space' : ''}${panning ? ' is-panning' : ''}${hovered ? ' is-hovered' : ''}`}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={endGesture}
      onPointerCancel={endGesture}
      onPointerEnter={() => { hoverRef.current = true; setHovered(true); }}
      onPointerLeave={() => { hoverRef.current = false; setHovered(false); setGhost(null); setWireCur(null); }}
      onDoubleClick={(e) => {
        if (tool === 'wire' && wirePts.length >= 2) { finishWire(); return; }
        if (tool === 'select' && !readOnly && !space) {
          const { sx, sy } = local(e);
          insertBend(toWorld(viewRef.current, sx, sy));
        }
      }}
      onContextMenu={onContextMenu}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('application/zs-part')) {
          e.preventDefault();
          e.dataTransfer.dropEffect = 'copy';
        }
      }}
      onDrop={(e) => {
        const raw = e.dataTransfer.getData('application/zs-part');
        if (!raw) return;
        e.preventDefault();
        let spec: PlaceSpec;
        try { spec = JSON.parse(raw); } catch { return; }
        const r = stageRef.current!.getBoundingClientRect();
        const w = toWorld(viewRef.current, e.clientX - r.left, e.clientY - r.top);
        placeRef.current(spec, w);
      }}
    >
      <svg
        ref={svgRef}
        className="stage-svg"
        role="application"
        aria-label="Board canvas"
        aria-describedby="ws-canvas-help ws-canvas-summary"
        tabIndex={0}
      >
        <g transform={`translate(${view.x} ${view.y}) scale(${k})`}>
          {/* Nets (pin-accurate routed copper, shared schematic core) */}
          {netGeo.map((n) => (hiddenNetIds.has(n.id) ? null : (
            <g key={n.id} className={`c-net-group${hotNetIds.has(n.id) ? ' hot' : ''}`} role="img" aria-label={`Net ${n.name}`}>
              {/* Rails take their colour (§7). Inline style, not the stroke/fill
                  attributes: presentation attributes lose to the .c-net class
                  rule and cannot carry a var() at all. */}
              <path className="c-net" d={n.d} style={n.colour ? { stroke: n.colour } : undefined} vectorEffect="non-scaling-stroke" />
              {n.junctions.map((j, i) => (
                <circle key={i} className="c-junction" cx={j.x} cy={j.y} r="3.2" style={n.colour ? { fill: n.colour } : undefined} vectorEffect="non-scaling-stroke" />
              ))}
            </g>
          )))}
          {/* User wires (P4b wire tool) — drawn as a physical strand: a
              spline through the bend points with a sheath under-stroke and
              solder pads at the ends; bend handles (P5c-2) still win. */}
          {wiresL.map((w) => {
            if (w.hidden || !layerVis(w.layer)) return null;
            const pts = wirePtsOf(w);
            if (wireDrag && wireDrag.id === w.id && pts[wireDrag.index]) {
              pts[wireDrag.index] = { x: wireDrag.x, y: wireDrag.y };
            }
            const flat = flatPts(pts);
            const spline = wireSplinePath(flat);
            const selW = selWire === w.id && !layerLock(w.layer);
            const pins = pts.length ? [pts[0], pts[pts.length - 1]] : [];
            return (
              <g key={w.id} className={`c-wire-group${selW ? ' sel' : ''}${hot.wire === w.id ? ' hot' : ''}`}>
                <path className="c-wire-sheath" d={spline.d} vectorEffect="non-scaling-stroke" />
                <path className="c-wire" d={spline.d} vectorEffect="non-scaling-stroke" />
                {pins.map((p, i) => (
                  <circle key={i} className="c-wire-pad" cx={p.x} cy={p.y} r="2.6" vectorEffect="non-scaling-stroke" />
                ))}
                {selW && pts.map((p, i) => (
                  <circle key={i} className="c-bend" cx={p.x} cy={p.y} r={4.5 / view.k} vectorEffect="non-scaling-stroke" />
                ))}
              </g>
            );
          })}
          {wirePts.length > 0 && wireCur && (
            <path
              className="c-wire c-wire-live"
              d={wireSplinePath(flatPts([...arrayPts(wirePts), wireCur])).d}
              vectorEffect="non-scaling-stroke"
            />
          )}
          {/* P10c §5.3: while Running the selected wire pins a probe chip with
              its solved net voltage — the readout the plotter will graph later. */}
          {running && selWire && (() => {
            const w = wiresL.find((x) => x.id === selWire);
            if (!w || w.hidden || !layerVis(w.layer)) return null;
            const net = w.net ? listNets(design).find((n) => n.id === w.net) : null;
            const volts = net ? simVolts?.[net.name || net.id] : undefined;
            if (volts === undefined) return null;
            const pts = wirePtsOf(w);
            const mid = pts.length ? pts[Math.floor(pts.length / 2)] : null;
            if (!mid) return null;
            return (
              <g className="c-probe" transform={`translate(${mid.x} ${mid.y - 18 / view.k})`} role="img"
                aria-label={`Probe: net ${net!.name || net!.id} at ${fmtV(volts)}`}>
                <rect className="c-probe-chip" x={-34 / view.k} y={-11 / view.k} width={68 / view.k} height={22 / view.k} rx={6 / view.k} />
                <text className="c-probe-text" x={0} y={4 / view.k} textAnchor="middle">
                  {`${net!.name || net!.id} · ${fmtV(volts)}`}
                </text>
              </g>
            );
          })()}
          {/* Green relative-snapping guides + copper snap diamond (§9.4) */}
          {guides.map((g, i) => (
            <line
              key={`g${i}`}
              className="c-guide"
              x1={g.axis === 'v' ? g.at : g.from}
              y1={g.axis === 'v' ? g.from : g.at}
              x2={g.axis === 'v' ? g.at : g.to}
              y2={g.axis === 'v' ? g.to : g.at}
              vectorEffect="non-scaling-stroke"
            />
          ))}
          {snapPt && (
            <rect className="c-diamond" x={snapPt.x - 4} y={snapPt.y - 4} width={8} height={8} transform={`rotate(45 ${snapPt.x} ${snapPt.y})`} />
          )}
          {/* Parts */}
          {compsL.map((c) => {
            if (c.hidden) return null;   // Objects-tree visibility toggle (P4c)
            const p = dragPos?.get(c.id) ?? { x: c.x, y: c.y };
            const isSel = sel.includes(c.id);
            const hs = 6 / k;
            const label = `${refdes.get(c.id) || c.name}, ${c.name}, at ${(p.x / UNIT).toFixed(1)} by ${(p.y / UNIT).toFixed(1)} mm${c.locked ? ', locked' : ''}`;
            return (
              <g
                key={c.id}
                className={`c-part${isSel ? ' sel' : ''}${c.locked ? ' locked' : ''}${pulse.includes(c.id) ? ' pulse' : ''}`}
                transform={`translate(${p.x} ${p.y})`}
                role="img"
                aria-label={label}
              >
                <rect className="c-part-box" x={-PART_W / 2} y={-PART_H / 2} width={PART_W} height={PART_H} rx={4} vectorEffect="non-scaling-stroke" />
                <g className="c-part-glyph" transform={c.rotation ? `rotate(${Number(c.rotation) || 0})` : undefined}>
                  {(SYMBOLS[symbolFor(c)] || SYMBOLS.generic).paths.map((pth, pi) => (
                    <path key={pi} className={pth.fill ? 'c-sym-fill' : 'c-sym'} d={pth.d} vectorEffect="non-scaling-stroke" />
                  ))}
                  {/* P15 §7 — pins read like a real schematic: a polarity tick on
                      polarised pins, the pin-1 square, the pin's short name,
                      and (while a program runs) the driven level as the dot's
                      rail colour. */}
                  {Object.entries(pinLayout(symbolFor(c), pinNames.get(c.id) || [])).map(([pn, pin]) => {
                    const level = pinLevels?.[`${c.id}|${pn}`];
                    const pinCls = level === 'hi' ? 'c-pin c-pin-hi' : level === 'lo' ? 'c-pin c-pin-lo' : 'c-pin';
                    return (
                      <g key={pn}>
                        {pin.pol && (
                          <line
                            className="c-pin-pol"
                            x1={pin.x + (pin.side === 'left' ? 6 : pin.side === 'right' ? -6 : 0)}
                            y1={pin.y + (pin.side === 'top' ? 6 : pin.side === 'bottom' ? -6 : 0)}
                            x2={pin.x + (pin.side === 'left' ? 10 : pin.side === 'right' ? -10 : 0)}
                            y2={pin.y + (pin.side === 'top' ? 10 : pin.side === 'bottom' ? -10 : 0)}
                          />
                        )}
                        <circle className={pinCls} cx={pin.x} cy={pin.y} r="2.2" vectorEffect="non-scaling-stroke" />
                        {pin1.get(c.id) === pn && (
                          <rect className="c-pin1" x={pin.x - 5} y={pin.y - 5} width="10" height="10" rx="1.5" vectorEffect="non-scaling-stroke" />
                        )}
                        {pin.id !== undefined && pin.id !== null && pin.id !== '' && (
                          <text className="c-pin-name" x={pin.x + pinLabelOffset(pin).x} y={pin.y + pinLabelOffset(pin).y} textAnchor={pinLabelAnchor(pin)}>
                            {pin.id}
                          </text>
                        )}
                      </g>
                    );
                  })}
                </g>
                {(() => {
                  // P10c §3.2/§3.18: the solved state renders ON the part —
                  // LED bloom (b = (I/If)^0.6) or resistor scorch. aria-hidden:
                  // the state is announced via the part's label + the status bar.
                  const st = simStates?.[c.id];
                  if (!st) return null;
                  if (st.led && st.led !== 'off') {
                    const g = ledGlowFor(c.value, c.name);
                    const { b } = ledBrightness(st.amps);   // §3.2: b = (I/If)^0.6
                    return (
                      <g className={`c-sim-state c-led-state ${st.led}`} aria-hidden="true">
                        <circle className="c-led-bloom" cx={0} cy={0} r={ledBloom(b)} fill={g.glow}
                          opacity={Math.min(b, 1) * 0.55} style={{ filter: `blur(${(ledBloom(b) / 2).toFixed(1)}px)` }} />
                        <circle className="c-led-core" cx={0} cy={0} r={PART_W / 5} fill={g.core} opacity={Math.min(b, 1)} />
                      </g>
                    );
                  }
                  if (st.resistor === 'hot' || st.resistor === 'overload') {
                    return (
                      <g className={`c-sim-state c-res-state ${st.resistor}`} aria-hidden="true">
                        <rect className="c-res-scorch" x={-PART_W / 2} y={-PART_H / 2} width={PART_W} height={PART_H} rx={4} />
                      </g>
                    );
                  }
                  return null;
                })()}
                <text className="c-part-ref" x={0} y={-PART_H / 2 - 5}>{refdes.get(c.id)}</text>
                <text className="c-part-name" x={0} y={PART_H / 2 + 14}>{trunc(c.name, 13)}</text>
                {c.locked && (
                  <g className="c-lock" transform={`translate(${PART_W / 2 - 15} ${-PART_H / 2 + 5})`}>
                    <path d="M1 4h8v6H1z" />
                    <path d="M2.6 4V2.6a2.4 2.4 0 0 1 4.8 0V4" fill="none" stroke="currentColor" strokeWidth="1.4" />
                  </g>
                )}
                {isSel && [[-1, -1], [1, -1], [-1, 1], [1, 1]].map(([sx, sy], i) => (
                  <rect
                    key={i}
                    className="c-handle"
                    x={(sx * PART_W) / 2 - hs / 2}
                    y={(sy * PART_H) / 2 - hs / 2}
                    width={hs}
                    height={hs}
                  />
                ))}
              </g>
            );
          })}
          {/* Comment pins (§10.16) + text labels */}
          {commentsL.map((c) => (c.hidden ? null : (
            <g key={c.id} className="c-comment" transform={`translate(${c.x} ${c.y})`} role="img" aria-label={`Comment: ${c.text || 'empty'}`}>
              <circle className="c-comment-bubble" r={9} vectorEffect="non-scaling-stroke" />
              <path className="c-comment-tail" d="M-3 7 L0 12.5 L1.5 7.5 Z" />
              <rect className="c-comment-line" x={-4} y={-1.5} width={8} height={3} rx={1.5} />
            </g>
          )))}
          {textsL.map((t) => (t.hidden || !layerVis(t.layer) ? null : (
            <text
              key={t.id}
              className="c-text"
              x={t.x}
              y={t.y}
              fontSize={t.size || undefined}
              transform={t.rotation ? `rotate(${t.rotation} ${t.x} ${t.y})` : undefined}
              role="img"
              aria-label={`Text: ${t.text}`}
            >{t.text}</text>
          )))}
          {/* Measure (dimension line + mono readout, §9.4) */}
          {measure && (() => {
            const { a, b } = measure;
            const len = Math.hypot(b.x - a.x, b.y - a.y) / UNIT;
            const ang = Math.atan2(b.y - a.y, b.x - a.x);
            const px = -Math.sin(ang) * (6 / k);
            const py = Math.cos(ang) * (6 / k);
            return (
              <g className="c-measure">
                <line x1={a.x} y1={a.y} x2={b.x} y2={b.y} vectorEffect="non-scaling-stroke" />
                <line x1={a.x - px} y1={a.y - py} x2={a.x + px} y2={a.y + py} vectorEffect="non-scaling-stroke" />
                <line x1={b.x - px} y1={b.y - py} x2={b.x + px} y2={b.y + py} vectorEffect="non-scaling-stroke" />
                <text className="c-measure-label" x={(a.x + b.x) / 2} y={(a.y + b.y) / 2 - 6 / k} fontSize={11 / k} textAnchor="middle">
                  {len.toFixed(2)} mm
                </text>
              </g>
            );
          })()}
          {/* Place ghost — 60 ms follow lag (§9.9), transform-only */}
          {tool === 'place' && ghost && (
            <g className="c-ghost" style={{ transform: `translate(${ghost.x}px, ${ghost.y}px)` }}>
              <rect className="c-part-box" x={-PART_W / 2} y={-PART_H / 2} width={PART_W} height={PART_H} rx={4} vectorEffect="non-scaling-stroke" />
              <text className="c-part-name" x={0} y={4} textAnchor="middle" fontSize={11 / k}>Component</text>
            </g>
          )}
          {/* Hot-net label — inverse-scaled so it stays legible at any zoom */}
          {hotLabel && hotLabel.mid && (
            <g transform={`translate(${hotLabel.mid.x} ${hotLabel.mid.y})`}>
              <text className="c-netlabel" y={-7 / k} fontSize={11 / k} textAnchor="middle">{hotLabel.name}</text>
            </g>
          )}
        </g>
        {/* Marquee — screen space, solid = window / dashed = crossing (not color alone) */}
        {marquee && (
          <rect
            className={`c-marquee${crossingMarquee ? ' crossing' : ''}`}
            x={Math.min(marquee.x0, marquee.x1)}
            y={Math.min(marquee.y0, marquee.y1)}
            width={Math.abs(marquee.x1 - marquee.x0)}
            height={Math.abs(marquee.y1 - marquee.y0)}
          />
        )}
      </svg>

      <p id="ws-canvas-help" className="sr-only">
        Interactive board canvas. Scroll or pinch to zoom, space-drag or middle-drag to pan.
        Press V, W, P, C, M or T to pick a tool — Escape returns to Select.
        Click to select, Shift-click to add, drag on empty space for a marquee;
        arrow keys nudge the selection, Delete removes it, 0 fits the board and 1 is real size.
        The Objects panel lists everything with Up/Down/Enter/F2 keyboard editing.
      </p>
      <p id="ws-canvas-summary" className="sr-only" aria-live="polite">{summary}</p>

      {readOnly && (
        <p className="ws-ro-banner" role="status" onPointerDown={(e) => e.stopPropagation()}>
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
            <circle cx="12" cy="12" r="9" /><path d="M12 8v5M12 16.5v.01" />
          </svg>
          {running
            ? (paused
              ? 'Simulation paused — press Resume or Step to continue.'
              : 'Simulation running — editing is paused. Stop to edit the board.')
            : 'Read-only view — editing wants a window of at least 1280\u00a0×\u00a0720. Resize to edit.'}
        </p>
      )}

      {!readOnly && (
        <div className="tool-palette" role="toolbar" aria-label="Canvas tools" aria-orientation="vertical" onPointerDown={(e) => e.stopPropagation()}>
          {TOOL_BTN.map((t) => (
            <button
              key={t.tool}
              type="button"
              className={`tool-btn${tool === t.tool ? ' active' : ''}`}
              aria-pressed={tool === t.tool}
              title={`${t.label} (${t.key})`}
              aria-label={`${t.label} — ${t.key}`}
              onClick={() => setTool(t.tool)}
            >
              <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                {t.icon}
              </svg>
            </button>
          ))}
        </div>
      )}

      <div className="zoom-ctl" role="group" aria-label="Zoom controls" onPointerDown={(e) => e.stopPropagation()}>
        <button type="button" className="zoom-btn" aria-label="Zoom out" title="Zoom out" onClick={() => zoomCenter(0.8)}>
          <svg width="14" height="14" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M5 12h14" /></svg>
        </button>
        <button type="button" className="zoom-pct mono" title="Reset to 100% (1)" onClick={realSize}>{Math.round(k * 100)}%</button>
        <button type="button" className="zoom-btn" aria-label="Zoom in" title="Zoom in" onClick={() => zoomCenter(1.25)}>
          <svg width="14" height="14" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>
        </button>
        <button type="button" className="zoom-btn" aria-label="Fit board" title="Fit the board (0)" onClick={fit}>
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M9 4H4v5m11-5h5v5M9 20H4v-5m11 5h5v-5" />
          </svg>
        </button>
        <button type="button" className="zoom-btn zoom-one" aria-label="Real size, 1:1" title="Real size (1:1)" onClick={realSize}>1:1</button>
      </div>

      {empty && !readOnly && (
        <p className="stage-hint">
          Blank sheet — <kbd>P</kbd> places a part, <kbd>W</kbd> draws a wire, or right-click for AI shortcuts
        </p>
      )}

      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          world={menu.world}
          part={menu.part}
          refdes={(menu.part && refdes.get(menu.part.id)) || ''}
          readOnly={readOnly}
          onPrompt={onPrompt}
          onComment={(wx, wy) => setDlg({ kind: 'comment', x: wx, y: wy, text: '' })}
          onLock={(part) => onChange({ ...design, components: compsL.map((c) => (c.id === part.id ? { ...c, locked: !c.locked } : c)) })}
          onDuplicate={(part) => {
            const copy = { ...part, id: newId('comp'), x: part.x + GRID * 4, y: part.y + GRID * 4, locked: false };
            onChange({ ...design, components: [...compsL, copy] });
            setSel([copy.id]);
          }}
          onClose={() => setMenu(null)}
        />
      )}

      {dlg && (
        <Dialog
          title={dlg.kind === 'comment' ? (dlg.id ? 'Edit comment' : 'Add comment') : (dlg.id ? 'Edit text' : 'Add text')}
          onClose={() => setDlg(null)}
          size="s"
          footer={(
            <>
              {dlg.id && (
                <button type="button" className="btn btn-ghost" disabled={readOnly} onClick={delDlg}>Delete</button>
              )}
              <button type="button" className="btn btn-ghost" onClick={() => setDlg(null)}>Cancel</button>
              <button type="button" className="btn btn-primary" disabled={readOnly || !dlg.text.trim()} onClick={saveDlg}>
                {dlg.id ? 'Save' : 'Add'}
              </button>
            </>
          )}
        >
          <label className="field">
            <span className="field-label">{dlg.kind === 'comment' ? 'Comment' : 'Text label'}</span>
            {dlg.kind === 'comment' ? (
              <textarea
                className="textarea"
                rows={3}
                value={dlg.text}
                placeholder="What should the team know?"
                onChange={(e) => setDlg({ ...dlg, text: e.target.value })}
              />
            ) : (
              <input
                className="input"
                value={dlg.text}
                placeholder="Label text"
                onChange={(e) => setDlg({ ...dlg, text: e.target.value })}
              />
            )}
          </label>
        </Dialog>
      )}
    </div>
  );
}

const wirePtsOf = (w: CWire | undefined): Array<{ x: number; y: number }> => {
  if (!w || !Array.isArray(w.points)) return [];
  const out: Array<{ x: number; y: number }> = [];
  for (let i = 0; i + 1 < w.points.length; i += 2) out.push({ x: w.points[i], y: w.points[i + 1] });
  return out;
};
const arrayPts = (flat: number[]): Array<{ x: number; y: number }> => {
  const out: Array<{ x: number; y: number }> = [];
  for (let i = 0; i + 1 < flat.length; i += 2) out.push({ x: flat[i], y: flat[i + 1] });
  return out;
};
const flatPts = (pts: Array<{ x: number; y: number }>): number[] => pts.flatMap((p) => [p.x, p.y]);

// P15 §7 — where a pin's name sits relative to its dot, and how it anchors.
const pinLabelOffset = (pin: SymPin): { x: number; y: number } => {
  const pos = pin.pos || pin.side;
  if (pos === 'left') return { x: -7, y: 3 };
  if (pos === 'right') return { x: 7, y: 3 };
  if (pos === 'top') return { x: 0, y: -5 };
  return { x: 0, y: 11 };
};
const pinLabelAnchor = (pin: SymPin): 'start' | 'middle' | 'end' => {
  const pos = pin.pos || pin.side;
  return pos === 'left' ? 'end' : pos === 'right' ? 'start' : 'middle';
};

function hitWire(wires: CWire[], w: { x: number; y: number }, th: number): CWire | null {
  for (let i = wires.length - 1; i >= 0; i--) {
    const wire = wires[i];
    if (wire.hidden) continue;
    const pts = wirePtsOf(wire);
    for (let k = 1; k < pts.length; k++) {
      if (distToSeg(w, { x1: pts[k - 1].x, y1: pts[k - 1].y, x2: pts[k].x, y2: pts[k].y }) < th) return wire;
    }
  }
  return null;
}

function distToSeg(w: { x: number; y: number }, s: { x1: number; y1: number; x2: number; y2: number }): number {
  const dx = s.x2 - s.x1;
  const dy = s.y2 - s.y1;
  const len2 = dx * dx + dy * dy;
  if (len2 === 0) return Math.hypot(w.x - s.x1, w.y - s.y1);
  let t = ((w.x - s.x1) * dx + (w.y - s.y1) * dy) / len2;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(w.x - (s.x1 + t * dx), w.y - (s.y1 + t * dy));
}

export type { Design } from './model';
export default memo(CanvasStage);
