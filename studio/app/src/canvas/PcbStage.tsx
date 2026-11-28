// PCB view (P7; real footprints and routed copper P18) — the board as the fab
// will make it. Everything drawn here comes from the board model (pcb.ts):
// the same land patterns, placement, outline and silkscreen the Gerbers
// carry. Parts place themselves the first time they appear and stay where
// they are dragged (design.pcb, so schematic edits never move the board);
// a double-click turns a part a quarter turn. Copper is the autorouter's:
// routed per layer, with any connection it could not make left as a dashed
// line and counted in the status. The toolbar's "Ground pour" switch is stored
// in the design (design.fab.pour) and fills the free bottom layer with ground
// copper, drawn as the rectangles the Gerbers carry.
//
// "Route by hand" is a mode, shown by its pressed button, a banner and the
// crosshair cursor. In it a click (or Enter at the keyboard cursor) on a pad
// starts a track, clicks on the board add points on the 0.25 mm grid, V
// changes layer and drops a via, and a pad of the same net ends it. What is
// drawn is stored in the design (pcbmanual.ts), so undo, redo and reload
// treat it like a moved part; the router then routes the rest around it and
// the copper check measures it. A track can be selected and deleted; an
// autorouted net can be locked, which stores its copper as it stands.
// Dragging still pans; parts do not move in this mode. While a track is being
// drawn, the piece under the cursor and the pieces already placed are measured
// against the pads, the stored copper, the edge and the holes, and one that
// would fail the check is drawn red and named.
//
// Stored copper follows the pads it ends on (pcbmanual.ts). Every edit made
// here is committed on top of the copper as the board shows it, so a part
// that is moved or turned and the copper re-shaped to reach it are one step
// of history, and the status line says what was re-shaped.
//
// A part is on the top of the board or on the bottom (design.pcb[id].side).
// Pressing a part picks it, and so does N from the keyboard; the Flip button
// and the F key turn the picked part over. A bottom part is drawn as it lies
// seen from above: mirrored, its outline dashed, its surface-mount pads hollow
// and dashed, its designator lettered backwards as the bottom silkscreen has
// it. What was picked, which side it is on and what a flip did are announced.
//
// Read-only when the project is opened for viewing.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent as RKeyboardEvent, PointerEvent as RPointerEvent } from 'react';
import { listComps, listNets, refdesMap } from './model';
import type { Design } from './model';
import { chainCost, totalPts } from './netart';
import { boardOf, COPPER_LAYERS, padLayers, storedPcb } from './pcb';
import type { BoardPart, Side } from './pcb';
import { partSilk } from './silk';
import { copperFor } from './fabwork';
import type { CopperResult } from './fabwork';
import { fabSettingsOf } from './pcbpour';
import { addRoute, deleteStored, deleteTrack, drawnFault, followText, lockNet, settleCopper, storedCopper, unlockNet } from './pcbmanual';
import type { Followed, RoutePoint } from './pcbmanual';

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

const SNAP = 0.25;                                   // hand-drawn points sit on this grid, mm
const snap = (v: number): number => Math.round(v / SNAP) * SNAP;
const LAYER_NAME = ['top', 'bottom'];
const EVERY_LAYER = LAYER_NAME.map((_, i) => i);
/** Where the parts are and what copper is stored: the same text for the same board, whichever object carries it. */
const layoutKey = (d: Design): string => JSON.stringify([(d as { pcb?: unknown }).pcb, (d as { fab?: unknown }).fab]);
const MOVE_KEYS = 'N picks the next part (Shift+N the one before), F turns the picked part over to the other side of the board, Escape lets go of it.';
const ROUTE_KEYS = 'Arrow keys move the cursor (Shift for 2.5 mm), N goes to the next pad, Enter places a point or picks what is under the cursor, V changes layer, Backspace takes the last point back, Escape cancels, T picks the next track, Delete removes a hand-drawn track, L locks the picked net.';

interface Draft { net: number; startPad: number; points: RoutePoint[] }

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
  // The picked part (its id): the one the Flip button and the F key act on.
  const [selected, setSelected] = useState<string | null>(null);
  const [partNote, setPartNote] = useState('');

  // Route-by-hand mode.
  const [mode, setModeState] = useState<'move' | 'route'>('move');
  const modeRef = useRef(mode);
  const [layer, setLayer] = useState<0 | 1>(0);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [cursor, setCursor] = useState<Pt | null>(null);
  const [picked, setPicked] = useState<number | null>(null);      // index into routing.tracks
  const [note, setNote] = useState('');
  // What the last move here did to the stored copper, and the board it left.
  const [lastMove, setLastMove] = useState<{ key: string; followed: Followed } | null>(null);
  const click = useRef<{ x: number; y: number; el: Element; moved: boolean } | null>(null);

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

  // Refit on tab entry and big edits; not while drawing, where every stored
  // track is an edit and the view must stay where the user put it.
  useEffect(() => { if (modeRef.current !== 'route') fit(); }, [dirty, fit]);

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
    if (mode === 'route') {
      // A press that does not move is a click on what was under it; one that moves pans.
      click.current = { x: e.clientX, y: e.clientY, el: target, moved: false };
      const v = viewRef.current;
      const r = hostRef.current!.getBoundingClientRect();
      panRef.current = { sx: e.clientX - r.left, sy: e.clientY - r.top, vx: v.x, vy: v.y };
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
      hostRef.current!.focus({ preventScroll: true });
      return;
    }
    const hit = target.closest('[data-comp]');
    pressed.current = hit ? hit.getAttribute('data-comp') : null;
    if (hit) {
      choose(partById.get(hit.getAttribute('data-comp')!));
      hostRef.current!.focus({ preventScroll: true });
    }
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
    if (mode === 'route') {
      const c = click.current;
      if (c && !c.moved && Math.hypot(e.clientX - c.x, e.clientY - c.y) < 4) return;
      if (c) { c.moved = true; setPanning(true); }
      else { const w = toWorld(e); setCursor({ x: snap(w.x), y: snap(w.y) }); }
    }
    if (panRef.current) {
      const r = hostRef.current!.getBoundingClientRect();
      const p = panRef.current;
      setView({ ...viewRef.current, x: p.vx + (e.clientX - r.left - p.sx), y: p.vy + (e.clientY - r.top - p.sy) });
    }
  };

  // The design with its copper stored as the board shows it: what every edit here starts from.
  const settled = (): Design => settleCopper(design, board).design;
  const commit = (next: Design) => onChange(settleCopper(next, boardOf(next, refdesMap(listComps(next)))).design);

  // A placement keeps whatever else is stored for the part (its rotation, its
  // side). The copper attached to the part is re-shaped in the same change.
  // The top side is stored as no side at all.
  const place = (id: string, next: { x: number; y: number; rot?: number; side?: Side }) => {
    const from = settled();
    const stored = storedPcb(from);
    const { side, ...where } = next;
    const entry: Record<string, unknown> = { ...(stored[id] || {}), ...where };
    if (side === 'bottom') entry.side = 'bottom'; else if (side === 'top') delete entry.side;
    const moved = { ...from, pcb: { ...stored, [id]: entry } } as Design;
    const s = settleCopper(moved, boardOf(moved, refdesMap(listComps(moved))));
    setLastMove({ key: layoutKey(s.design), followed: s.followed });
    onChange(s.design);
  };

  const endGesture = (e?: RPointerEvent<HTMLDivElement>) => {
    const c = click.current;
    click.current = null;
    if (c && !c.moved && e && e.type === 'pointerup') {
      const w = toWorld(e);
      const pad = c.el.closest('[data-pad]');
      const track = c.el.closest('[data-track]');
      actAt({ x: snap(w.x), y: snap(w.y) }, pad ? Number(pad.getAttribute('data-pad')) : -1, track ? Number(track.getAttribute('data-track')) : -1);
    }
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
    if (readOnly || mode === 'route') return;
    const p = pressed.current ? partById.get(pressed.current) : undefined;
    if (p) place(p.id, { x: p.x, y: p.y, rot: (p.rot + 90) % 360 });
  };

  // ── picking a part and turning it over ───────────────────────────────────────
  const selectedPart = selected ? partById.get(selected) : undefined;
  const other = (side: Side): Side => (side === 'bottom' ? 'top' : 'bottom');
  const describe = (p: BoardPart): string => `${p.ref}${p.value ? ` ${p.value}` : ''}, ${p.fp.label}, on the ${p.side} side`;
  const choose = (p: BoardPart | undefined) => {
    setSelected(p ? p.id : null);
    setPartNote(p ? `${describe(p)}.${readOnly ? '' : ` F turns it over to the ${other(p.side)}.`}` : '');
  };
  const flip = () => {
    backToBoard();
    if (readOnly || mode === 'route') return;
    const p = selectedPart;
    if (!p) { setPartNote('Pick a part first: press it, or use N.'); return; }
    setPartNote(`${p.ref} turned over: it is now on the ${other(p.side)} side.`);
    place(p.id, { x: p.x, y: p.y, side: other(p.side) });
  };

  const settings = fabSettingsOf(design);
  const togglePour = () => {
    const from = settled();
    const fab = { ...((from as { fab?: Record<string, unknown> }).fab || {}) };
    if (settings.pour) delete fab.pour; else fab.pour = true;
    commit({ ...from, fab } as Design);
  };

  // ── route by hand ────────────────────────────────────────────────────────────
  const routing = copper?.routing;
  const check = copper?.check;
  const draftWidth = draft && routing ? routing.rules.nets[draft.net].width : 0.25;
  // What a piece drawn now is measured against: the copper that stays when it is stored.
  const fixedCopper = useMemo(
    () => ({ tracks: (routing?.tracks || []).filter((t) => t.manual), vias: (routing?.vias || []).filter((v) => v.manual) }),
    [routing],
  );
  const faultOf = (net: number, a: Pt, b: Pt, layers: number[], width: number): string =>
    (routing && width > 0 ? drawnFault(board, routing.rules, fixedCopper, { net, layers, a, b, width }) : '');
  const padLabel = (pi: number) => `${board.parts[board.pads[pi].part].ref} pad ${board.pads[pi].num}`;
  const setMode = (next: 'move' | 'route') => {
    modeRef.current = next;
    setModeState(next);
    setDraft(null);
    setPicked(null);
    setNote(next === 'route' ? 'Route by hand: pick a pad to start a track.' : '');
    if (next === 'route') {
      if (!cursor) setCursor({ x: snap((bounds.minX + bounds.maxX) / 2), y: snap((bounds.minY + bounds.maxY) / 2) });
      hostRef.current?.focus({ preventScroll: true });
    }
  };
  // A new design object means new copper: an index into the old tracks no longer names anything.
  useEffect(() => { setPicked(null); }, [design]);

  const switchLayer = () => {
    const other: 0 | 1 = layer === 0 ? 1 : 0;
    const sideName = (pi: number) => LAYER_NAME[padLayers(board.pads[pi])[0]];
    if (!draft) { setLayer(other); setNote(`Drawing on the ${LAYER_NAME[other]} layer.`); return; }
    const last = draft.points[draft.points.length - 1];
    if (draft.points.length === 1) {
      // Still on the starting pad: a through-hole pad is on both layers already.
      if (!padLayers(board.pads[draft.startPad]).includes(other)) { setNote(`${padLabel(draft.startPad)} is a surface-mount pad on the ${sideName(draft.startPad)} layer: a via cannot stand in it. Add a point first, then change layer.`); return; }
      setDraft({ ...draft, points: [{ ...last, layer: other }] });
      setLayer(other);
      setNote(`Leaving ${padLabel(draft.startPad)} on the ${LAYER_NAME[other]} layer.`);
      return;
    }
    if (draft.points.length > 1 && draft.points[draft.points.length - 2].x === last.x && draft.points[draft.points.length - 2].y === last.y) {
      // Changed layer here a moment ago: change back and the via goes.
      setDraft({ ...draft, points: draft.points.slice(0, -1) });
      setLayer(other);
      setNote(`Back on the ${LAYER_NAME[other]} layer; no via.`);
      return;
    }
    setDraft({ ...draft, points: [...draft.points, { x: last.x, y: last.y, layer: other }] });
    setLayer(other);
    const bad = faultOf(draft.net, last, last, EVERY_LAYER, routing?.rules.viaDia || 0);
    setNote(`Via at ${mm(last.x - bounds.minX)}, ${mm(bounds.maxY - last.y)} mm; now on the ${LAYER_NAME[other]} layer.${bad ? ` The via ${bad}.` : ''}`);
  };

  const actOnPad = (pi: number) => {
    const pad = board.pads[pi];
    if (!routing) { setNote('The board is still being routed.'); return; }
    if (pad.net < 0) { setNote(`${padLabel(pi)} is not on a net.`); return; }
    if (!draft) {
      const start = (padLayers(pad).includes(layer) ? layer : padLayers(pad)[0]) as 0 | 1;
      setLayer(start);
      setPicked(null);
      setDraft({ net: pad.net, startPad: pi, points: [{ x: pad.x, y: pad.y, layer: start }] });
      setNote(`${board.nets[pad.net].name} from ${padLabel(pi)} on the ${LAYER_NAME[start]} layer: add points, then pick another ${board.nets[pad.net].name} pad.`);
      return;
    }
    if (pad.net !== draft.net) { setNote(`${padLabel(pi)} is on ${board.nets[pad.net].name}; this track is on ${board.nets[draft.net].name}.`); return; }
    if (pi === draft.startPad) { setNote('That is the pad the track started from.'); return; }
    if (!padLayers(pad).includes(layer)) { setNote(`${padLabel(pi)} is a surface-mount pad on the ${LAYER_NAME[padLayers(pad)[0]]} layer: change layer (V) before ending on it.`); return; }
    const points = [...draft.points, { x: pad.x, y: pad.y, layer }];
    const rules = routing.rules;
    const next = addRoute(settled(), board.nets[draft.net].ids[0], rules.nets[draft.net].width, points, { d: rules.viaDia, drill: rules.viaDrill });
    const vias = points.filter((p, i) => i > 0 && points[i - 1].layer !== p.layer).length;
    setDraft(null);
    setNote(`${board.nets[draft.net].name}: ${padLabel(draft.startPad)} to ${padLabel(pi)} drawn by hand${vias ? ` with ${vias} via${vias === 1 ? '' : 's'}` : ''}. The rest is routed around it.`);
    commit(next);
  };

  const trackNear = (w: Pt): number => {
    let best = -1;
    let bestD = Infinity;
    (routing?.tracks || []).forEach((t, i) => {
      for (let k = 1; k < t.pts.length; k++) {
        const a = t.pts[k - 1];
        const b = t.pts[k];
        const len2 = (b.x - a.x) ** 2 + (b.y - a.y) ** 2;
        const u = len2 > 0 ? clamp(((w.x - a.x) * (b.x - a.x) + (w.y - a.y) * (b.y - a.y)) / len2, 0, 1) : 0;
        const d = Math.hypot(w.x - (a.x + u * (b.x - a.x)), w.y - (a.y + u * (b.y - a.y))) - t.width / 2;
        if (d < bestD) { bestD = d; best = i; }
      }
    });
    return bestD <= 0.2 ? best : -1;
  };
  const pick = (i: number) => {
    const t = routing!.tracks[i];
    setPicked(i);
    setNote(`${board.nets[t.net].name}, a ${t.manual ? 'hand-drawn or locked' : 'routed'} track on the ${LAYER_NAME[t.layer]} layer. ${t.manual ? 'Delete removes it.' : 'L locks the net as it stands.'}`);
  };

  /** A click, or Enter at the cursor: on a pad, on a track, or on bare board. */
  const actAt = (w: Pt, padIndex: number, trackIndex: number) => {
    if (readOnly) return;
    setCursor(w);
    if (padIndex >= 0) { actOnPad(padIndex); return; }
    if (draft) {
      const last = draft.points[draft.points.length - 1];
      if (last.x === w.x && last.y === w.y) return;
      setDraft({ ...draft, points: [...draft.points, { x: w.x, y: w.y, layer }] });
      const bad = faultOf(draft.net, last, w, [layer], draftWidth);
      setNote(`Point ${draft.points.length} at ${mm(w.x - bounds.minX)}, ${mm(bounds.maxY - w.y)} mm on the ${LAYER_NAME[layer]} layer.${bad ? ` The track to it ${bad}.` : ''}`);
      return;
    }
    if (trackIndex >= 0 && routing?.tracks[trackIndex]) { pick(trackIndex); return; }
    setPicked(null);
    setNote('Pick a pad to start a track, or a track to select it.');
  };

  const pickedTrack = picked !== null && routing ? routing.tracks[picked] : undefined;
  // A toolbar button that acts on the board hands the keyboard back to it.
  const backToBoard = () => hostRef.current?.focus({ preventScroll: true });
  const removePicked = () => {
    backToBoard();
    if (!pickedTrack?.manual || !pickedTrack.id) { setNote('Pick a hand-drawn or locked track first.'); return; }
    setNote(`${board.nets[pickedTrack.net].name} track deleted; the connection goes back to the autorouter.`);
    commit(deleteTrack(settled(), pickedTrack.id));
  };
  const lockPicked = () => {
    backToBoard();
    if (!pickedTrack || !routing) { setNote('Pick a track of the net to lock first.'); return; }
    const name = board.nets[pickedTrack.net].name;
    if (!routing.tracks.some((t) => t.net === pickedTrack.net && !t.manual)) { setNote(`${name} has no routed copper left to lock.`); return; }
    setNote(`${name} locked: its copper stays as it is.`);
    commit(lockNet(settled(), board, routing, pickedTrack.net));
  };
  const unlockPicked = () => {
    backToBoard();
    if (!pickedTrack) return;
    setNote(`${board.nets[pickedTrack.net].name} unlocked: its copper goes back to the autorouter.`);
    commit(unlockNet(settled(), board, pickedTrack.net));
  };
  const orphans = routing?.orphans || [];
  const stored = useMemo(() => storedCopper(design), [design]);

  const moveCursor = (to: Pt) => {
    setCursor(to);
    // Keep the cursor on screen.
    const el = hostRef.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const v = viewRef.current;
    const sx = to.x * v.k + v.x;
    const sy = to.y * v.k + v.y;
    if (sx < 30 || sy < 60 || sx > r.width - 30 || sy > r.height - 60) setView({ ...v, x: r.width / 2 - to.x * v.k, y: r.height / 2 - to.y * v.k });
  };

  const onKeyDown = (e: RKeyboardEvent<HTMLDivElement>) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if ((e.target as Element).closest('.pcb-tools')) return;          // the toolbar's buttons keep their own keys
    if (mode !== 'route') {
      const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
      if (k === 'n') {
        const list = board.parts;
        if (!list.length) return;
        const at = selectedPart ? list.indexOf(selectedPart) : -1;
        choose(list[at < 0 ? (e.shiftKey ? list.length - 1 : 0) : (at + (e.shiftKey ? -1 : 1) + list.length) % list.length]);
      } else if (k === 'f' && !readOnly) flip();
      else if (k === 'Escape' && selected) choose(undefined);
      else return;
      e.preventDefault();
      return;
    }
    if (readOnly) return;
    const at = cursor || { x: snap((bounds.minX + bounds.maxX) / 2), y: snap((bounds.minY + bounds.maxY) / 2) };
    const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    if (key.startsWith('Arrow')) {
      const step = e.shiftKey ? 2.5 : SNAP;
      moveCursor({
        x: clamp(snap(at.x + (key === 'ArrowLeft' ? -step : key === 'ArrowRight' ? step : 0)), bounds.minX, bounds.maxX),
        y: clamp(snap(at.y + (key === 'ArrowUp' ? -step : key === 'ArrowDown' ? step : 0)), bounds.minY, bounds.maxY),
      });
    } else if (key === 'n') {
      // The next pad worth going to: any pad on a net, or while drawing the pads of that net.
      const pads = board.pads.filter((p) => p.net >= 0 && (!draft || (p.net === draft.net && p.index !== draft.startPad)));
      if (!pads.length) { setNote('There is no pad to go to.'); e.preventDefault(); return; }
      const here = pads.findIndex((p) => Math.abs(p.x - at.x) < 1e-6 && Math.abs(p.y - at.y) < 1e-6);
      const next = pads[(here + (e.shiftKey ? -1 : 1) + pads.length) % pads.length] || pads[0];
      moveCursor({ x: next.x, y: next.y });
      setNote(`${padLabel(next.index)}, ${board.nets[next.net].name}.`);
    } else if (key === 'Enter' || key === ' ') {
      const pad = board.pads.find((p) => (p.shape === 'circle'
        ? Math.hypot(at.x - p.x, at.y - p.y) <= p.w / 2
        : Math.abs(at.x - p.x) <= p.w / 2 && Math.abs(at.y - p.y) <= p.h / 2));
      actAt(at, pad ? pad.index : -1, pad || draft ? -1 : trackNear(at));
    } else if (key === 'v') {
      switchLayer();
    } else if (key === 'Backspace' && draft) {
      if (draft.points.length <= 1) { setDraft(null); setNote('Track cancelled.'); }
      else {
        const points = draft.points.slice(0, -1);
        setDraft({ ...draft, points });
        setLayer(points[points.length - 1].layer);
        setNote(`Last point taken back; ${points.length - 1} left.`);
      }
    } else if (key === 'Delete' || (key === 'Backspace' && !draft)) {
      removePicked();
    } else if (key === 't') {
      const n = routing?.tracks.length || 0;
      if (draft) setNote('Finish or cancel the track being drawn first.');
      else if (!n) setNote('There is no track to pick.');
      else pick(picked === null ? (e.shiftKey ? n - 1 : 0) : (picked + (e.shiftKey ? -1 : 1) + n) % n);
    } else if (key === 'l') {
      lockPicked();
    } else if (key === 'Escape') {
      if (draft) { setDraft(null); setNote('Track cancelled.'); }
      else if (picked !== null) { setPicked(null); setNote('Nothing picked.'); }
      else setMode('move');
    } else return;
    e.preventDefault();
  };

  const shift = (p: BoardPart): Pt => (dragPos && dragPos.id === p.id ? { x: dragPos.x - p.x, y: dragPos.y - p.y } : { x: 0, y: 0 });
  const path = (points: Pt[]) => points.map((q, i) => `${i ? 'L' : 'M'}${mm(q.x)},${mm(q.y)}`).join(' ');

  const fixedCount = routing ? routing.tracks.filter((t) => t.manual).length : 0;
  const status = !board.parts.length ? ''
    : !copper ? 'routing…'
    : !routing!.connections ? 'no connections to route'
    : `${routing!.routed} of ${routing!.connections} connection${routing!.connections === 1 ? '' : 's'} routed · clearance check ${check!.ok ? 'passed' : `failed (${check!.count})`}`;
  const pours = routing?.pours;
  const pourStatus = (!pours ? ''
    : pours.length ? ` · ground pour ${mm(Math.round(pours[0].area))} mm² on ${board.nets[pours[0].net].name}`
    : ` · no ground pour: ${routing!.pourNote}`)
    + (fixedCount ? ` · ${fixedCount} track${fixedCount === 1 ? '' : 's'} drawn by hand or locked` : '');
  const draftRuns: Array<{ layer: number; pts: Pt[] }> = [];
  if (draft) {
    draft.points.forEach((p, i) => {
      const prev = draft.points[i - 1];
      if (!prev || prev.layer !== p.layer) draftRuns.push({ layer: p.layer, pts: [] });
      draftRuns[draftRuns.length - 1].pts.push(p);
    });
  }
  const draftVias = draft ? draft.points.filter((p, i) => i > 0 && draft.points[i - 1].layer !== p.layer) : [];
  // The pieces placed so far that would fail the check, and the one under the cursor.
  const draftFaults: Array<{ a: Pt; b: Pt; width: number }> = [];
  let rubberFault = '';
  if (draft) {
    const viaD = routing?.rules.viaDia || 0;
    draft.points.forEach((p, i) => {
      const prev = draft.points[i - 1];
      if (!prev) return;
      const via = prev.layer !== p.layer;
      if (faultOf(draft.net, prev, p, via ? EVERY_LAYER : [p.layer], via ? viaD : draftWidth)) draftFaults.push({ a: prev, b: p, width: via ? viaD : draftWidth });
    });
    const last = draft.points[draft.points.length - 1];
    if (cursor && (cursor.x !== last.x || cursor.y !== last.y)) rubberFault = faultOf(draft.net, last, cursor, [layer], draftWidth);
  }
  const saidFault = useRef('');
  useEffect(() => {
    if (rubberFault && !saidFault.current) setNote(`From here the track ${rubberFault}.`);
    saidFault.current = rubberFault;
  }, [rubberFault]);

  const banner = mode !== 'route' ? ''
    : draft ? `Route by hand · ${board.nets[draft.net].name} from ${padLabel(draft.startPad)} · ${LAYER_NAME[layer]} layer · ${draft.points.length - 1} point${draft.points.length === 2 ? '' : 's'} · pick a ${board.nets[draft.net].name} pad to finish${rubberFault ? ` · from here the track ${rubberFault}` : ''}`
    : `Route by hand · ${LAYER_NAME[layer]} layer · pick a pad to start, or a track to select it`;

  const below = board.parts.filter((p) => p.side === 'bottom');
  // Bottom parts first: what is on the top is drawn over them.
  const drawn = [...below, ...board.parts.filter((p) => p.side !== 'bottom')];
  const here = useMemo(() => layoutKey(design), [design]);
  const followed: Followed = {
    moved: (routing?.followed?.moved || 0) + (lastMove?.key === here ? lastMove.followed.moved : 0),
    rerouted: (routing?.followed?.rerouted || 0) + (lastMove?.key === here ? lastMove.followed.rerouted : 0),
    stretched: routing?.followed?.stretched || 0,
  };
  const followStatus = routing && followText(followed) ? ` · ${followText(followed)}` : '';

  return (
    <div
      ref={hostRef}
      className={`pcb-stage${panning ? ' is-panning' : ''}${dragPos ? ' is-dragging' : ''}`}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={endGesture}
      onPointerCancel={endGesture}
      onDoubleClick={onDoubleClick}
      onKeyDown={onKeyDown}
      tabIndex={0}
      role="application"
      aria-label={mode === 'route'
        ? 'PCB view, routing by hand — pick a pad to start a track, add points, pick a pad of the same net to finish'
        : 'PCB view — drag a part to move it, double-click to turn it, F turns the picked part over to the other side, wheel zooms, drag the board to pan'}
      aria-describedby={mode === 'route' ? 'pcb-route-keys' : 'pcb-move-keys'}
      data-mode={mode}
      data-layer={LAYER_NAME[layer]}
      data-draft={draft ? draft.points.length : 0}
      data-fixed={fixedCount}
      data-followed={copper ? `${followed.rerouted}/${followed.moved}/${followed.stretched}` : 'pending'}
      data-draft-fault={rubberFault || undefined}
      data-draft-faults={draftFaults.length}
      data-routed={copper ? `${routing!.routed}/${routing!.connections}` : 'pending'}
      data-check={copper ? (check!.ok ? 'pass' : 'fail') : 'pending'}
      data-pour={!copper || !pours ? 'off' : pours.length ? 'on' : 'none'}
      data-selected={selectedPart ? selectedPart.ref : undefined}
      data-bottom={below.length}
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
              {[1, 0].map((side) => routing.tracks.map((t, i) => (t.layer !== side ? null : (
                <path
                  key={`${side}-${i}`}
                  className={`pcb-copper ${side === 0 ? 'pcb-l-top' : 'pcb-l-bottom'}${t.manual ? ' pcb-manual' : ''}${picked === i ? ' is-picked' : ''}`}
                  data-net={board.nets[t.net].name}
                  data-track={i}
                  data-manual={t.manual ? t.id : undefined}
                  style={{ strokeWidth: t.width }}
                  d={path(t.pts)}
                />
              ))))}
              {routing.tracks.map((t, i) => (t.manual ? <path key={`m${i}`} className="pcb-manual-mark" d={path(t.pts)} /> : null))}
              {routing.vias.map((v, i) => (
                <g key={`v${i}`} data-manual={v.manual ? v.id : undefined}>
                  <circle className={`pcb-via${v.manual ? ' pcb-manual' : ''}`} cx={v.x} cy={v.y} r={v.d / 2} />
                  <circle className="pcb-drill" cx={v.x} cy={v.y} r={v.drill / 2} />
                </g>
              ))}
              {routing.unrouted.map((u, i) => {
                const a = board.pads[u.a];
                const b = board.pads[u.b];
                return <line key={`u${i}`} className="pcb-rat" data-net={board.nets[u.net].name} x1={a.x} y1={a.y} x2={b.x} y2={b.y} />;
              })}
              {orphans.length > 0 && stored.tracks.filter((t) => orphans.includes(t.id)).map((t) => (
                <path key={`o${t.id}`} className="pcb-copper pcb-orphan" style={{ strokeWidth: t.width }} d={path(t.pts)} />
              ))}
            </g>
          )}
          {drawn.map((p) => {
            const d = shift(p);
            const silk = partSilk(board, p);
            const strokes = (lines: typeof silk.lines) => lines.map(([x1, y1, x2, y2]) => `M${mm(x1)},${mm(y1)} L${mm(x2)},${mm(y2)}`).join(' ');
            const onBottom = p.side === 'bottom';
            return (
              <g
                key={p.id}
                className={`pcb-part${p.fp.generic ? ' is-generic' : ''}${onBottom ? ' is-bottom' : ''}${selected === p.id ? ' is-selected' : ''}`}
                data-ref={p.ref}
                data-side={p.side}
                transform={`translate(${d.x} ${d.y})`}
              >
                {p.body.round
                  ? <circle className="pcb-body" data-comp={p.id} cx={p.x} cy={p.y} r={p.body.w / 2} />
                  : <rect className="pcb-body" data-comp={p.id} x={p.x - p.body.w / 2} y={p.y - p.body.h / 2} width={p.body.w} height={p.body.h} />}
                <path className="pcb-silk pcb-silk-outline" style={{ strokeWidth: silk.width }} d={strokes(silk.lines.slice(0, silk.outline))} />
                <path className="pcb-silk pcb-silk-text" style={{ strokeWidth: silk.width }} d={strokes(silk.lines.slice(silk.outline))} />
                {silk.dots.map((dot, i) => <circle key={`d${i}`} className="pcb-silk-dot" cx={dot.x} cy={dot.y} r={dot.d / 2} />)}
                {p.pads.map((pi) => {
                  const pad = board.pads[pi];
                  const net = pad.net >= 0 ? board.nets[pad.net].name : 'not connected';
                  const title = <title>{`${p.ref} · pad ${pad.num}${pad.pin ? ` · ${pad.pin}` : ''} · ${net}${onBottom ? ' · bottom side' : ''}`}</title>;
                  const through = padLayers(pad).length === COPPER_LAYERS.length;
                  const cls = `pcb-pad ${through ? 'pcb-pad-tht' : 'pcb-pad-smd'}${!through && onBottom ? ' pcb-pad-below' : ''}`;
                  return (
                    <g key={pi}>
                      {pad.shape === 'circle'
                        ? <circle className={cls} data-comp={p.id} data-pad={pi} data-pin={pad.pin || pad.num} cx={pad.x} cy={pad.y} r={pad.w / 2}>{title}</circle>
                        : <rect className={cls} data-comp={p.id} data-pad={pi} data-pin={pad.pin || pad.num} x={pad.x - pad.w / 2} y={pad.y - pad.h / 2} width={pad.w} height={pad.h} rx={pad.r || undefined}>{title}</rect>}
                      {pad.drill > 0 && <circle className="pcb-drill" cx={pad.x} cy={pad.y} r={pad.drill / 2} />}
                    </g>
                  );
                })}
              </g>
            );
          })}
          {check && !check.ok && check.violations.map((v, i) => (v.at ? <circle key={`f${i}`} className="pcb-fault" cx={v.at.x} cy={v.at.y} r={1.1} /> : null))}
          {mode === 'route' && (
            <g className="pcb-drawing">
              {draftRuns.map((run, i) => (
                <path key={`d${i}`} className={`pcb-copper pcb-draft ${run.layer === 0 ? 'pcb-l-top' : 'pcb-l-bottom'}`} style={{ strokeWidth: draftWidth }} d={path(run.pts)} />
              ))}
              {draftVias.map((p, i) => <circle key={`dv${i}`} className="pcb-via pcb-draft-via" cx={p.x} cy={p.y} r={(routing?.rules.viaDia || 0.8) / 2} />)}
              {draftFaults.map((f, i) => <line key={`df${i}`} className="pcb-draft-fault" style={{ strokeWidth: f.width }} x1={f.a.x} y1={f.a.y} x2={f.b.x} y2={f.b.y} />)}
              {draft && cursor && (
                <line
                  className={`pcb-rubber ${layer === 0 ? 'pcb-l-top' : 'pcb-l-bottom'}${rubberFault ? ' is-fault' : ''}`}
                  x1={draft.points[draft.points.length - 1].x} y1={draft.points[draft.points.length - 1].y} x2={cursor.x} y2={cursor.y}
                />
              )}
              {cursor && (
                <g className="pcb-cursor" data-x={cursor.x} data-y={cursor.y}>
                  <line x1={cursor.x - 0.9} y1={cursor.y} x2={cursor.x + 0.9} y2={cursor.y} />
                  <line x1={cursor.x} y1={cursor.y - 0.9} x2={cursor.x} y2={cursor.y + 0.9} />
                  <circle cx={cursor.x} cy={cursor.y} r={0.35} />
                </g>
              )}
            </g>
          )}
        </g>
      </svg>
      {comps.length === 0 && (
        <p className="pcb-empty">Nothing to place yet — add parts on the schematic first.</p>
      )}
      {comps.length > 0 && board.parts.length === 0 && (
        <p className="pcb-empty">Nothing here has a footprint yet — ground and rail labels are not parts.</p>
      )}
      {board.parts.length > 0 && (
        <div className="pcb-top">
          <div className="pcb-tools" role="toolbar" aria-label="PCB tools">
            <button type="button" className="pcb-tool" aria-pressed={mode === 'move'} onClick={() => setMode('move')} title="Drag parts to move them, double-click to turn them">
              Move parts
            </button>
            {mode === 'move' && (
              <button
                type="button"
                className="pcb-tool"
                data-tool="flip"
                disabled={readOnly || !selectedPart}
                onClick={flip}
                title="Turn the picked part over to the other side of the board (F). Press a part to pick it, or use N"
              >
                {selectedPart ? `Flip ${selectedPart.ref} to the ${other(selectedPart.side)}` : 'Flip part'}
              </button>
            )}
            <button
              type="button"
              className="pcb-tool"
              aria-pressed={mode === 'route'}
              disabled={readOnly}
              onClick={() => setMode('route')}
              title="Draw tracks yourself, lock the routed copper of a net, delete what you drew"
            >
              Route by hand
            </button>
            {mode === 'route' && (
              <>
                <button type="button" className="pcb-tool" data-tool="layer" onClick={switchLayer} title="Change the layer you draw on; while drawing this drops a via (V)">
                  {`Layer: ${LAYER_NAME[layer]}`}
                </button>
                {draft && (
                  <button type="button" className="pcb-tool" data-tool="cancel" onClick={() => { setDraft(null); setNote('Track cancelled.'); backToBoard(); }} title="Drop the track being drawn (Escape)">
                    Cancel track
                  </button>
                )}
                {pickedTrack && !pickedTrack.manual && (
                  <button type="button" className="pcb-tool" data-tool="lock" onClick={lockPicked} title="Store this net's routed copper as it stands, so the autorouter leaves it (L)">
                    {`Lock ${board.nets[pickedTrack.net].name}`}
                  </button>
                )}
                {pickedTrack?.manual && (
                  <>
                    <button type="button" className="pcb-tool" data-tool="delete" onClick={removePicked} title="Delete this track and the rest of the connection it was drawn as (Delete)">
                      Delete track
                    </button>
                    <button type="button" className="pcb-tool" data-tool="unlock" onClick={unlockPicked} title="Delete every stored track and via of this net: its copper goes back to the autorouter">
                      {`Unlock ${board.nets[pickedTrack.net].name}`}
                    </button>
                  </>
                )}
              </>
            )}
            {orphans.length > 0 && !readOnly && (
              <button type="button" className="pcb-tool" data-tool="orphans" onClick={() => commit(deleteStored(settled(), orphans))} title="Hand-drawn copper whose net is no longer on the board">
                {`Delete ${orphans.length} stray track${orphans.length === 1 ? '' : 's'}`}
              </button>
            )}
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
          {mode === 'move' && selectedPart && (
            <div className="pcb-mode" data-testid="pcb-picked" aria-hidden="true">
              <p className="pcb-mode-now mono">{`${selectedPart.ref} · ${selectedPart.fp.id} · ${selectedPart.side} side`}</p>
              <p className="pcb-mode-note">{partNote}</p>
              <p className="pcb-mode-keys">{MOVE_KEYS}</p>
            </div>
          )}
          {mode === 'route' && (
            <div className="pcb-mode" data-testid="pcb-mode">
              <p className="pcb-mode-now mono">{banner}</p>
              <p className="pcb-mode-note" role="status" aria-live="polite" data-testid="pcb-note">{note}</p>
              <p id="pcb-route-keys" className="pcb-mode-keys">{ROUTE_KEYS}</p>
            </div>
          )}
        </div>
      )}
      <p className="pcb-legend mono" aria-hidden="true">
        <span className="pcb-key pcb-key-top" /> top copper · <span className="pcb-key pcb-key-bottom" /> bottom copper · dashed = not routed · {mode === 'route' ? 'pick a pad to draw a track, drag to pan' : below.length > 0 ? 'dashed outline = part on the bottom' : 'drag a part to move it, double-click to turn it'}
      </p>
      {status && <p className="pcb-status mono" role="status" data-testid="pcb-status">{status}{pourStatus}{followStatus}</p>}
      {check && !check.ok && (
        <ul className="pcb-faults" data-testid="pcb-faults" aria-label="Problems the copper check found">
          {check.violations.slice(0, 3).map((v, i) => <li key={i}>{v.text}</li>)}
          {check.count > 3 && <li>{`and ${check.count - 3} more`}</li>}
        </ul>
      )}
      {mode === 'move' && (
        <>
          <p className="sr-only" role="status" aria-live="polite" data-testid="pcb-part-note">{partNote}</p>
          <p id="pcb-move-keys" className="sr-only">{MOVE_KEYS}</p>
        </>
      )}
      <span className="sr-only">{`PCB: ${board.parts.length} parts with footprints${below.length ? ` (${below.length} on the bottom side: ${below.map((p) => p.ref).join(', ')})` : ''}, ${board.nets.length} nets`}</span>
    </div>
  );
}
