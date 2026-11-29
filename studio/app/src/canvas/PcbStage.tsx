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
// "Board" is a third mode: the outline and the mounting holes are the user's
// to set (design.fab.outline and design.fab.holes; outline.ts). Its panel
// chooses Automatic, Rectangle, Circle or Polygon and takes the sizes as
// numbers; on the board the outline's handles (the corners and edges of a
// rectangle, the centre and rim of a circle, the corners of a polygon, the
// outline as a whole, each hole) are dragged with the mouse or picked with N
// and moved with the arrow keys. Each change is one step of history, an
// outline that cannot be a board is refused with the reason, and what was
// done is announced. Parts do not move in this mode, and a part that the
// outline leaves over its edge is named in the notes, not moved.
//
// A board has two copper layers or four (design.fab.layers; pcb.ts). The
// Board panel chooses, and on four layers says which layers carry the ground
// pour and whether a supply net has a plane. Each layer is drawn in its own
// colour and, for the inner two, its own line pattern (long dashes, dots) and
// its own hatching where it is poured, so that they are told apart without
// colour; the keys at the bottom left are buttons that hide and show a layer.
// Routing by hand picks its layer among all of them, by button, with V and
// Shift+V, or by number. Going back from four layers to two is asked about
// first when copper is stored on an inner layer: that copper is kept, drawn
// dashed, reported by the check and refuses the Gerbers until the board has
// four layers again or it is deleted.
//
// Read-only when the project is opened for viewing.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent as RKeyboardEvent, PointerEvent as RPointerEvent } from 'react';
import { listComps, listNets, refdesMap } from './model';
import type { Design } from './model';
import { chainCost, totalPts } from './netart';
import { boardOf, copperLayer, INNER_LAYERS, layerName, padLayers, storedPcb } from './pcb';
import type { BoardPart, Side } from './pcb';
import { MAX_HOLE, MIN_HOLE, outlineFault, pathOf, storedHoles, storedOutline } from './outline';
import type { StoredHole, StoredOutline } from './outline';
import { addCorner, boxOf, EDIT_GRID, handlesOf, midpointsOf, moveHandle, newHole, outlineSize, removeCorner, startOutline } from './outlineedit';
import type { Handle } from './outlineedit';
import { partSilk } from './silk';
import { copperFor } from './fabwork';
import type { CopperResult } from './fabwork';
import { defaultPourLayer, fabSettingsOf, groundNetOf, notMade } from './pcbpour';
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
/** The class that gives a copper layer its colour and, for an inner layer, its line pattern. */
const layerClass = (layer: number): string => (layer === 0 ? 'pcb-l-top' : layer === 1 ? 'pcb-l-bottom' : layer === INNER_LAYERS[0] ? 'pcb-l-inner1' : 'pcb-l-inner2');
/** What tells a layer from the others besides its colour, in words. */
const layerLook = (layer: number): string => (layer === INNER_LAYERS[0] ? ', drawn in long dashes' : layer === INNER_LAYERS[1] ? ', drawn in dots' : '');
/** Where the parts are and what copper is stored: the same text for the same board, whichever object carries it. */
const layoutKey = (d: Design): string => JSON.stringify([(d as { pcb?: unknown }).pcb, (d as { fab?: unknown }).fab]);
const MOVE_KEYS = 'N picks the next part (Shift+N the one before), F turns the picked part over to the other side of the board, Escape lets go of it.';
const BOARD_KEYS = 'N picks the next handle of the outline or the next hole (Shift+N the one before), the arrow keys move it by 0.5 mm (Shift for 2.5 mm), A adds a corner after the picked corner of a polygon, H adds a hole, Delete removes the picked corner or hole, Escape lets go of the handle, then leaves. Sizes are typed in the fields.';
const ROUTE_KEYS = 'Arrow keys move the cursor (Shift for 2.5 mm), N goes to the next pad, Enter places a point or picks what is under the cursor, V changes layer, Backspace takes the last point back, Escape cancels, T picks the next track, Delete removes a hand-drawn track, L locks the picked net.';
const ROUTE_KEYS_FOUR = ROUTE_KEYS.replace('V changes layer', 'V goes to the next layer down and Shift+V to the next one up (past the bottom comes the top), 1 to 4 pick a layer counted from the top');

interface Draft { net: number; startPad: number; points: RoutePoint[] }
type Mode = 'move' | 'route' | 'board';
type ShapeKind = 'auto' | StoredOutline['kind'];
const SHAPE_NAME: Record<ShapeKind, string> = { auto: 'Automatic', rect: 'Rectangle', circle: 'Circle', polygon: 'Polygon' };
const round3 = (v: number): number => Math.round(v * 1000) / 1000 + 0;

/** A length in millimetres typed as a number: stored on Enter or when the field is left, put back when it is refused. */
function MmField({ label, field, value, disabled, onSet }: { label: string; field: string; value: number; disabled: boolean; onSet: (v: number) => boolean }) {
  const [text, setText] = useState(String(value));
  useEffect(() => { setText(String(value)); }, [value]);
  const store = () => {
    const v = Number(text.replace(',', '.'));
    if (text.trim() === '' || !Number.isFinite(v)) { setText(String(value)); return; }
    if (v !== value && !onSet(v)) setText(String(value));
  };
  return (
    <label className="pcb-field">
      <span>{label}</span>
      <input
        type="text"
        inputMode="decimal"
        size={6}
        value={text}
        data-field={field}
        disabled={disabled}
        aria-label={`${label} in millimetres`}
        onChange={(e) => setText(e.target.value)}
        onBlur={store}
        onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); store(); } else if (e.key === 'Escape') setText(String(value)); }}
      />
      <span aria-hidden="true">mm</span>
    </label>
  );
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
  // The picked part (its id): the one the Flip button and the F key act on.
  const [selected, setSelected] = useState<string | null>(null);
  const [partNote, setPartNote] = useState('');

  // Route-by-hand mode.
  const [mode, setModeState] = useState<Mode>('move');
  const modeRef = useRef(mode);
  const [layer, setLayer] = useState<number>(0);
  // The copper layers not drawn just now: a choice about the view, not about the board, so it is not stored.
  const [hidden, setHidden] = useState<number[]>([]);
  const [layerNote, setLayerNote] = useState('');
  const [askTwo, setAskTwo] = useState(false);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [cursor, setCursor] = useState<Pt | null>(null);
  const [picked, setPicked] = useState<number | null>(null);      // index into routing.tracks
  const [note, setNoteText] = useState('');
  // Counts the notes the user's own actions wrote. The announcement of a fault
  // under the cursor arrives a render later and must not replace such a note.
  const said = useRef(0);
  const heard = useRef(0);
  const setNote = (text: string) => { said.current += 1; setNoteText(text); };
  // What the last move here did to the stored copper, and the board it left.
  const [lastMove, setLastMove] = useState<{ key: string; followed: Followed } | null>(null);
  const click = useRef<{ x: number; y: number; el: Element; moved: boolean } | null>(null);
  // Board mode: the picked handle, the handle being dragged and what the drag would store.
  const [handle, setHandle] = useState<string | null>(null);
  const [boardNote, setBoardNote] = useState('');
  const [askAuto, setAskAuto] = useState(false);
  const edgeRef = useRef<{ id: string; sx: number; sy: number; moved: boolean } | null>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const [edgeDraft, setEdgeDraft] = useState<{ outline: StoredOutline | null; holes: StoredHole[] } | null>(null);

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
  /** In Board mode: how much of the view's top the toolbar covers, and how much of its bottom the panel. */
  const clearOf = (height: number): [number, number] => [44, Math.min(height / 2, (panelRef.current?.offsetHeight || 190) + 80)];
  const fit = useCallback(() => {
    const el = hostRef.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    // In Board mode the toolbar lies over the top of the view and the panel over the bottom: the board is fitted into what is left between them, where every handle can be reached.
    const [over, under] = modeRef.current === 'board' ? clearOf(r.height) : [0, 0];
    const w = Math.max(1, bounds.maxX - bounds.minX + 4);
    const h = Math.max(1, bounds.maxY - bounds.minY + 4);
    const k = clamp(Math.min(r.width / w, (r.height - over - under) / h), 0.5, 40);
    const cx = (bounds.minX + bounds.maxX) / 2;
    const cy = (bounds.minY + bounds.maxY) / 2;
    const next = { k, x: r.width / 2 - cx * k, y: over + (r.height - over - under) / 2 - cy * k };
    const now = viewRef.current;
    // The same view again is no change: a board too large for the view at the least zoom is fitted once, not for ever.
    if (Math.abs(next.k - now.k) < 1e-6 && Math.abs(next.x - now.x) < 0.5 && Math.abs(next.y - now.y) < 0.5) return;
    setView(next);
  }, [bounds, setView]);

  // Refit on tab entry and big edits; not while drawing, where every stored
  // track is an edit and the view must stay where the user put it.
  // Nor while the outline is being set, where the board must not jump under the handle in hand.
  useEffect(() => { if (modeRef.current === 'move') fit(); }, [dirty, fit]);
  // Entering Board mode fits the board once, clear of the panel; leaving it gives the whole view back.
  const fitRef = useRef(fit);
  fitRef.current = fit;
  const lastMode = useRef<Mode>('move');
  useEffect(() => {
    if (mode === 'board' || lastMode.current === 'board') fitRef.current();
    lastMode.current = mode;
  }, [mode]);
  // While the outline is being set the view stays put, unless the board has
  // grown or moved out of it, or the panel has grown over it. Looked at after
  // every render in that mode, and never with a handle in hand.
  useEffect(() => {
    const el = hostRef.current;
    if (modeRef.current !== 'board' || !el || edgeRef.current || panRef.current) return;
    const r = el.getBoundingClientRect();
    const [over, under] = clearOf(r.height);
    const v = viewRef.current;
    const seen = (x: number, y: number) => x * v.k + v.x >= 0 && x * v.k + v.x <= r.width && y * v.k + v.y >= over - 1 && y * v.k + v.y <= r.height - under + 1;
    if (!seen(bounds.minX, bounds.minY) || !seen(bounds.maxX, bounds.maxY)) fitRef.current();
  });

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
    if (target.closest('.pcb-tools, .pcb-board, .pcb-legend')) { pressed.current = null; return; }
    if (mode === 'board') {
      const grip = readOnly ? null : target.closest('[data-handle]');
      const add = readOnly ? null : target.closest('[data-add]');
      hostRef.current!.focus({ preventScroll: true });
      if (add) { addCornerAfter(Number(add.getAttribute('data-add'))); return; }
      if (grip) {
        const w = toWorld(e);
        const id = grip.getAttribute('data-handle')!;
        edgeRef.current = { id, sx: w.x, sy: w.y, moved: false };
        pickHandle(id);
        (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
        return;
      }
      const v = viewRef.current;
      const r = hostRef.current!.getBoundingClientRect();
      panRef.current = { sx: e.clientX - r.left, sy: e.clientY - r.top, vx: v.x, vy: v.y };
      setPanning(true);
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
      return;
    }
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
    if (edgeRef.current) {
      const g = edgeRef.current;
      const w = toWorld(e);
      if (!g.moved && Math.hypot(w.x - g.sx, w.y - g.sy) * viewRef.current.k < 3) return;
      g.moved = true;
      setEdgeDraft(moveHandle(outlineSet, holesNow, g.id, w.x - g.sx, w.y - g.sy));
      return;
    }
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
    if (edgeRef.current) {
      const g = edgeRef.current;
      const d = edgeDraft;
      edgeRef.current = null;
      setEdgeDraft(null);
      if (g.moved && d) storeMove(g.id, d);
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
    if (readOnly || mode !== 'move') return;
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
    if (readOnly || mode !== 'move') return;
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
  const pours = routing?.pours;
  const groundNet = useMemo(() => groundNetOf(board), [board]);
  const draftWidth = draft && routing ? routing.rules.nets[draft.net].width : 0.25;
  // What a piece drawn now is measured against: the copper that stays when it is stored.
  const fixedCopper = useMemo(
    () => ({ tracks: (routing?.tracks || []).filter((t) => t.manual), vias: (routing?.vias || []).filter((v) => v.manual) }),
    [routing],
  );
  const faultOf = (net: number, a: Pt, b: Pt, layers: number[], width: number): string =>
    (routing && width > 0 ? drawnFault(board, routing.rules, fixedCopper, { net, layers, a, b, width }) : '');
  const padLabel = (pi: number) => `${board.parts[board.pads[pi].part].ref} pad ${board.pads[pi].num}`;
  const setMode = (next: Mode) => {
    modeRef.current = next;
    setModeState(next);
    setDraft(null);
    setPicked(null);
    setHandle(null);
    setAskAuto(false);
    setAskTwo(false);
    setEdgeDraft(null);
    edgeRef.current = null;
    if (next === 'board') setBoardNote(`Board: ${outlineSize(outlineSet)}, ${holeCount(board.holes.length)}. Choose a shape, type its size, or pick a handle on the board.`);
    setNote(next === 'route' ? 'Route by hand: pick a pad to start a track.' : '');
    if (next === 'route') {
      if (!cursor) setCursor({ x: snap((bounds.minX + bounds.maxX) / 2), y: snap((bounds.minY + bounds.maxY) / 2) });
      hostRef.current?.focus({ preventScroll: true });
    }
  };
  // A new design object means new copper: an index into the old tracks no longer names anything.
  useEffect(() => { setPicked(null); }, [design]);

  // ── the copper layers: which are shown, and which one is drawn on ────────────
  const layers = board.layers;
  const nameOf = (l: number): string => layerName(l, layers);
  const four = layers.length === 4;
  // A board that is back to two layers has no inner layer to draw on or to hide.
  useEffect(() => {
    if (!layers.includes(layer)) setLayer(layers[0]);
    if (hidden.some((l) => !layers.includes(l))) setHidden(hidden.filter((l) => layers.includes(l)));
  }, [layers, layer, hidden]);
  const shown = (l: number): boolean => !hidden.includes(l);
  const toggleShown = (l: number) => {
    const next = shown(l) ? [...hidden, l] : hidden.filter((h) => h !== l);
    setHidden(next);
    setLayerNote(`The ${nameOf(l)} copper layer is ${shown(l) ? 'hidden' : 'shown again'}: ${layers.length - next.length} of ${layers.length} layers shown.${shown(l) ? ' Its tracks and its pour are not drawn; they are still on the board and in every file.' : ''}`);
  };
  /** Drawing on a layer shows it. */
  const drawOn = (l: number) => {
    setLayer(l);
    if (hidden.includes(l)) setHidden(hidden.filter((h) => h !== l));
  };

  /** Changes the layer being drawn on: to `to`, or to the next one down (`back`: up), round past the bottom to the top. While drawing this drops a via. */
  const switchLayer = (to?: number, back = false) => {
    const at = layers.indexOf(layer);
    const other = to ?? layers[(at + (back ? layers.length - 1 : 1)) % layers.length];
    if (!layers.includes(other)) { setNote(`This board has no such layer: it has ${layers.map(nameOf).join(', ')}.`); return; }
    if (other === layer) { setNote(`Already on the ${nameOf(layer)} layer.`); return; }
    const sideName = (pi: number) => nameOf(padLayers(board.pads[pi], layers)[0]);
    if (!draft) { drawOn(other); setNote(`Drawing on the ${nameOf(other)} layer${layerLook(other)}.`); return; }
    const last = draft.points[draft.points.length - 1];
    if (draft.points.length === 1) {
      // Still on the starting pad: a through-hole pad is on every layer already.
      if (!padLayers(board.pads[draft.startPad], layers).includes(other)) { setNote(`${padLabel(draft.startPad)} is a surface-mount pad on the ${sideName(draft.startPad)} layer: a via cannot stand in it. Add a point first, then change layer.`); return; }
      setDraft({ ...draft, points: [{ ...last, layer: other }] });
      drawOn(other);
      setNote(`Leaving ${padLabel(draft.startPad)} on the ${nameOf(other)} layer.`);
      return;
    }
    const before = draft.points[draft.points.length - 2];
    if (before.x === last.x && before.y === last.y) {
      // Changed layer here a moment ago. Back to the layer it came from and the via goes; to another layer and the same via leads there.
      if (before.layer === other) {
        setDraft({ ...draft, points: draft.points.slice(0, -1) });
        drawOn(other);
        setNote(`Back on the ${nameOf(other)} layer; no via.`);
      } else {
        setDraft({ ...draft, points: [...draft.points.slice(0, -1), { ...last, layer: other }] });
        drawOn(other);
        setNote(`The via here now leads to the ${nameOf(other)} layer.`);
      }
      return;
    }
    setDraft({ ...draft, points: [...draft.points, { x: last.x, y: last.y, layer: other }] });
    drawOn(other);
    const bad = faultOf(draft.net, last, last, [...layers], routing?.rules.viaDia || 0);
    setNote(`Via at ${mm(last.x - bounds.minX)}, ${mm(bounds.maxY - last.y)} mm${four ? ', through all four layers' : ''}; now on the ${nameOf(other)} layer.${bad ? ` The via ${bad}.` : ''}`);
  };

  const actOnPad = (pi: number) => {
    const pad = board.pads[pi];
    if (!routing) { setNote('The board is still being routed.'); return; }
    if (pad.net < 0) { setNote(`${padLabel(pi)} is not on a net.`); return; }
    if (!draft) {
      const start = (padLayers(pad, board.layers).includes(layer) ? layer : padLayers(pad, board.layers)[0]);
      drawOn(start);
      setPicked(null);
      setDraft({ net: pad.net, startPad: pi, points: [{ x: pad.x, y: pad.y, layer: start }] });
      setNote(`${board.nets[pad.net].name} from ${padLabel(pi)} on the ${nameOf(start)} layer: add points, then pick another ${board.nets[pad.net].name} pad.`);
      return;
    }
    if (pad.net !== draft.net) { setNote(`${padLabel(pi)} is on ${board.nets[pad.net].name}; this track is on ${board.nets[draft.net].name}.`); return; }
    if (pi === draft.startPad) { setNote('That is the pad the track started from.'); return; }
    if (!padLayers(pad, board.layers).includes(layer)) { setNote(`${padLabel(pi)} is a surface-mount pad on the ${nameOf(padLayers(pad, board.layers)[0])} layer: change layer (V) before ending on it.`); return; }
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
    setNote(`${board.nets[t.net].name}, a ${t.manual ? 'hand-drawn or locked' : 'routed'} track on the ${nameOf(t.layer)} layer. ${t.manual ? 'Delete removes it.' : 'L locks the net as it stands.'}`);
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
      setNote(`Point ${draft.points.length} at ${mm(w.x - bounds.minX)}, ${mm(bounds.maxY - w.y)} mm on the ${nameOf(layer)} layer.${bad ? ` The track to it ${bad}.` : ''}`);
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
  // Tracks on an inner layer of a board that is back to two layers: kept, and reported like copper whose net is gone.
  const offLayer = routing?.offLayer || [];
  const strays = [...orphans, ...offLayer];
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

  // ── the board's outline and holes ────────────────────────────────────────────
  const outlineRead = useMemo(() => storedOutline(design), [design]);
  const outlineSet = outlineRead.outline;
  const holesListed = useMemo(() => storedHoles(design), [design]);
  const holesNow: StoredHole[] = useMemo(() => board.holes.map((h) => ({ x: round3(h.x), y: round3(h.y), d: h.d })), [board]);
  const shapeKind: ShapeKind = outlineSet ? outlineSet.kind : 'auto';
  const holeCount = (n: number): string => (n ? `${n} mounting hole${n === 1 ? '' : 's'}` : 'no mounting hole');
  const handles = useMemo(() => handlesOf(outlineSet, holesNow), [outlineSet, holesNow]);
  const handleNow: Handle | undefined = handle ? handles.find((h) => h.id === handle) : undefined;
  const whereMm = (x: number, y: number): string => `${mm(x - bounds.minX)}, ${mm(bounds.maxY - y)} mm`;

  /**
   * Stores an outline and, when given, a list of holes (null removes the
   * list), as one change. An outline that cannot be a board is refused with
   * the reason and nothing is stored.
   */
  const storeBoard = (outline: StoredOutline | null, holes: StoredHole[] | null | undefined, said: string): boolean => {
    if (readOnly) return false;
    const fault = outline ? outlineFault(outline) : '';
    if (fault) { setBoardNote(`Not stored: ${fault}.`); return false; }
    if (holes && holes.some((h) => !(h.d >= MIN_HOLE && h.d <= MAX_HOLE))) { setBoardNote(`Not stored: a mounting hole is ${MIN_HOLE} to ${MAX_HOLE} mm across.`); return false; }
    const from = settled();
    const fab: Record<string, unknown> = { ...((from as { fab?: Record<string, unknown> }).fab || {}) };
    if (outline) fab.outline = outline; else delete fab.outline;
    if (holes === null) delete fab.holes; else if (holes) fab.holes = holes;
    // A set outline finds a place itself for a part that has none stored. The first time one is set, every part is kept where it is.
    const pcb = { ...storedPcb(from) };
    if (outline && !outlineSet) for (const p of board.parts) if (p.auto) pcb[p.id] = { ...(pcb[p.id] || {}), x: p.x, y: p.y };
    setBoardNote(said);
    setAskAuto(false);
    commit({ ...from, pcb, fab } as Design);
    return true;
  };

  const chooseShape = (kind: ShapeKind) => {
    if (kind === 'auto') {
      if (!outlineSet && !outlineRead.refused && !holesListed) { setBoardNote('The outline is automatic already: a rectangle 6 mm beyond the parts, with four corner holes.'); return; }
      setAskAuto(true);
      setBoardNote(`Automatic sizes the board to the parts again, 6 mm beyond them, with four corner holes. ${outlineSet ? `The ${outlineSize(outlineSet)} you set` : 'The stored outline'}${holesListed ? ` and ${holesListed.length === 1 ? 'the hole' : `the ${holesListed.length} holes`} you placed` : ''} will be removed; the parts stay where they are. Remove, or keep?`);
      return;
    }
    if (outlineSet?.kind === kind) { setBoardNote(`The outline is a ${SHAPE_NAME[kind].toLowerCase()} already: ${outlineSize(outlineSet)}.`); return; }
    const next = startOutline(kind, outlineSet ? boxOf(outlineSet) : bounds);
    const holes = holesListed ? `${holesListed.length === 1 ? 'The hole' : `The ${holesListed.length} holes`} you placed ${holesListed.length === 1 ? 'is' : 'are'} kept`
      : kind === 'rect' ? 'It has a mounting hole at each corner where there is room' : 'It has no mounting hole until you add one';
    setHandle(null);
    storeBoard(next, undefined, `Outline set: ${outlineSize(next)}. ${outlineSet ? '' : 'The board no longer grows with the parts, and every part stays where it is. '}${holes}.`);
  };
  const backToAutomatic = () => {
    backToBoard();
    setHandle(null);
    storeBoard(null, null, 'The outline is automatic again: a rectangle 6 mm beyond the parts, with four corner holes.');
  };

  // ── how many copper layers, and what is poured on them ───────────────────────
  const innerStored = stored.tracks.filter((t) => INNER_LAYERS.includes(t.layer)).length;
  /** Stores a change to design.fab as one step, with what to say about it. */
  const storeFab = (change: (fab: Record<string, unknown>) => void, said: string) => {
    if (readOnly) return;
    const from = settled();
    const fab: Record<string, unknown> = { ...((from as { fab?: Record<string, unknown> }).fab || {}) };
    change(fab);
    setBoardNote(said);
    setAskTwo(false);
    commit({ ...from, fab } as Design);
  };
  const setLayerCount = (count: 2 | 4, sure = false) => {
    backToBoard();
    if (count === layers.length) { setBoardNote(`The board has ${count === 4 ? 'four' : 'two'} copper layers already.`); return; }
    if (count === 4) {
      storeFab((fab) => { fab.layers = 4; }, `The board has four copper layers now, from the top down: top, inner 1, inner 2, bottom. Vias and through-hole pads go through all four.${innerStored ? ` The ${innerStored === 1 ? 'track' : `${innerStored} tracks`} stored on the inner layers ${innerStored === 1 ? 'is' : 'are'} copper again.` : ''}${settings.pour && !settings.pourLayers ? ' The ground pour moves to the inner layer under the top unless you choose its layers.' : ''}`);
      return;
    }
    if (innerStored && !sure) {
      setAskTwo(true);
      setBoardNote(`Two layers leave no place for the ${innerStored === 1 ? 'track' : `${innerStored} tracks`} drawn by hand or locked on the inner layers. ${innerStored === 1 ? 'It is' : 'They are'} not deleted: ${innerStored === 1 ? 'it stays' : 'they stay'} in the design, drawn dashed in red, in no file, reported by the check, and the Gerbers are refused until the board has four layers again or you delete ${innerStored === 1 ? 'it' : 'them'} ("Delete stray tracks"). The autorouter makes those connections again on two layers where it can. Go to two layers, or stay on four?`);
      return;
    }
    const lost = [
      ...(settings.pourLayers && settings.pourLayers.some((l) => INNER_LAYERS.includes(l)) ? ['the ground pour chosen for an inner layer is not made'] : []),
      ...(settings.plane ? ['the supply plane is not made'] : []),
    ];
    storeFab((fab) => { delete fab.layers; }, `The board has two copper layers again: top and bottom.${innerStored ? ` ${innerStored === 1 ? 'One track' : `${innerStored} tracks`} on the inner layers ${innerStored === 1 ? 'is' : 'are'} kept and reported until dealt with.` : ''}${lost.length ? ` On two layers ${lost.join(' and ')}; the choice is kept for when the board has four again.` : ''}`);
  };
  // The layers the ground pour is on, as the board has them now.
  const pourOn = !settings.pour ? [] : (settings.pourLayers || [defaultPourLayer(layers)]).filter((l) => layers.includes(l));
  const togglePourLayer = (l: number) => {
    backToBoard();
    const next = layers.filter((q) => (q === l ? !pourOn.includes(q) : pourOn.includes(q)));
    const only = next.length === 1 && next[0] === defaultPourLayer(layers);
    storeFab((fab) => { if (!next.length) delete fab.pour; else if (only) fab.pour = true; else fab.pour = { layers: next }; },
      next.length ? `Ground pour on ${next.map((q) => `the ${nameOf(q)} layer`).join(' and ')}.` : 'No ground pour.');
  };
  const planeNets = board.nets.map((n, i) => ({ id: n.ids[0], name: n.name, i })).filter((n) => n.i !== groundNet && n.id && board.nets[n.i].pads.length > 1);
  const planeNow = settings.plane ? planeNets.find((n) => board.nets[n.i].ids.includes(settings.plane!.net)) : undefined;
  const planeMade = (pours || []).find((p) => p.net !== groundNet);
  const setPlane = (id: string) => {
    const net = planeNets.find((n) => n.id === id);
    storeFab((fab) => { if (net) fab.plane = { net: net.id }; else delete fab.plane; },
      net ? `A ${net.name} plane is asked for on the inner layer the ground pour leaves free. It joins the through-hole ${net.name} pads by thermal spokes and its vias solid, and what it joins needs no track.` : 'No supply plane.');
  };

  const setSize = (field: 'w' | 'h' | 'r' | 'd', v: number): boolean => {
    if (!outlineSet) return false;
    const next = { ...outlineSet, [field]: v } as StoredOutline;
    if (field === 'r' && v === 0) delete (next as { r?: number }).r;
    return storeBoard(next, undefined, `Outline: ${outlineSize(next)}.`);
  };
  const pickedHole = handleNow?.kind === 'hole' ? Number(handleNow.id.slice(1)) : -1;
  const setHoleSize = (v: number): boolean => {
    if (pickedHole < 0) return false;
    return storeBoard(outlineSet, holesNow.map((h, i) => (i === pickedHole ? { ...h, d: v } : h)), `Hole ${pickedHole + 1} is ${mm(v)} mm across.`);
  };

  const pickHandle = (id: string | null) => {
    setHandle(id);
    const h = id ? handles.find((q) => q.id === id) : undefined;
    setBoardNote(h ? `Picked ${h.label}, at ${whereMm(h.x, h.y)}. The arrow keys move it${h.kind === 'vertex' ? '; A adds a corner after it, Delete removes it' : h.kind === 'hole' ? '; Delete removes it' : ''}.` : 'Nothing picked.');
  };
  /** Stores what moving a handle gave. A hole that is moved makes the holes a list of the user's own. */
  const storeMove = (id: string, next: { outline: StoredOutline | null; holes: StoredHole[] }) => {
    const before = handles.find((q) => q.id === id);
    if (JSON.stringify(next) === JSON.stringify({ outline: outlineSet, holes: holesNow })) { setBoardNote(`${before ? before.label[0].toUpperCase() + before.label.slice(1) : 'It'} is where it was.`); return; }
    const h = handlesOf(next.outline, next.holes).find((q) => q.id === id);
    const at = h ? ` ${h.label[0].toUpperCase()}${h.label.slice(1)} at ${whereMm(h.x, h.y)}.` : '';
    if (id[0] === 'h') storeBoard(outlineSet, next.holes, `Hole moved.${at}`);
    else storeBoard(next.outline, id === 'move' && holesListed ? next.holes : undefined, `Outline: ${outlineSize(next.outline)}.${at}`);
  };
  const addCornerAfter = (i: number) => {
    if (outlineSet?.kind !== 'polygon') { setBoardNote('Only a polygon takes more corners.'); return; }
    const next = addCorner(outlineSet, i);
    if (storeBoard(next, undefined, `Corner added: the polygon has ${next.kind === 'polygon' ? next.pts.length : 0} corners. Corner ${i + 2} is picked; the arrow keys move it.`)) setHandle(`v${i + 1}`);
  };
  const addHole = () => {
    backToBoard();
    const hole = newHole(bounds, holesNow);
    if (storeBoard(outlineSet, [...holesNow, hole], `Hole ${holesNow.length + 1} added, ${mm(hole.d)} mm across, at ${whereMm(hole.x, hole.y)}. It is picked; the arrow keys move it.`)) setHandle(`h${holesNow.length}`);
  };
  const removePickedHandle = () => {
    backToBoard();
    if (!handleNow) { setBoardNote('Pick a corner of a polygon or a hole first.'); return; }
    if (handleNow.kind === 'hole') {
      if (storeBoard(outlineSet, holesNow.filter((_, i) => i !== pickedHole), `Hole ${pickedHole + 1} removed: ${holeCount(holesNow.length - 1)} left.`)) setHandle(null);
    } else if (handleNow.kind === 'vertex' && outlineSet) {
      const i = Number(handleNow.id.slice(1));
      const next = removeCorner(outlineSet, i);
      if (storeBoard(next, undefined, `Corner ${i + 1} removed: the polygon has ${next.kind === 'polygon' ? next.pts.length : 0} corners.`)) setHandle(null);
    } else setBoardNote(`${handleNow.label[0].toUpperCase()}${handleNow.label.slice(1)} cannot be removed.`);
  };
  const nudge = (key: string, far: boolean) => {
    const h = handleNow;
    if (!h) { setBoardNote('Pick a handle first: N goes to the next one.'); return; }
    const step = far ? 2.5 : EDIT_GRID;
    let dx = key === 'ArrowLeft' ? -step : key === 'ArrowRight' ? step : 0;
    let dy = key === 'ArrowUp' ? -step : key === 'ArrowDown' ? step : 0;
    // The rim of a circle has one way to go: out with Right or Up, in with Left or Down.
    if (h.kind === 'rim') { dx = key === 'ArrowRight' || key === 'ArrowUp' ? step : -step; dy = 0; }
    if (h.kind === 'edge' && ((h.id === 'n' || h.id === 's') ? dx !== 0 : dy !== 0)) { setBoardNote(`${h.label[0].toUpperCase()}${h.label.slice(1)} moves ${h.id === 'n' || h.id === 's' ? 'up and down' : 'left and right'} only.`); return; }
    storeMove(h.id, moveHandle(outlineSet, holesNow, h.id, dx, dy));
  };

  const onKeyDown = (e: RKeyboardEvent<HTMLDivElement>) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if ((e.target as Element).closest('.pcb-tools, .pcb-board, .pcb-legend')) return;   // the toolbar's buttons, the Board panel's fields and the layer keys keep their own keys
    if (mode === 'board') {
      const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
      if (k === 'Escape') {
        if (askAuto || askTwo) { setAskAuto(false); setAskTwo(false); setBoardNote('Kept as it is.'); }
        else if (handle) pickHandle(null);
        else setMode('move');
      } else if (readOnly) return;
      else if (k === 'n') {
        if (!handles.length) setBoardNote('The automatic outline has no handle and no hole of yours: choose a shape, or add a hole with H.');
        else {
          const at = handleNow ? handles.indexOf(handleNow) : -1;
          pickHandle(handles[at < 0 ? (e.shiftKey ? handles.length - 1 : 0) : (at + (e.shiftKey ? -1 : 1) + handles.length) % handles.length].id);
        }
      } else if (k.startsWith('Arrow')) nudge(k, e.shiftKey);
      else if (k === 'a') {
        if (handleNow?.kind === 'vertex') addCornerAfter(Number(handleNow.id.slice(1)));
        else setBoardNote('Pick a corner of a polygon first: the new corner goes after it.');
      } else if (k === 'h') addHole();
      else if (k === 'Delete' || k === 'Backspace') removePickedHandle();
      else return;
      e.preventDefault();
      return;
    }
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
      const last = draft && draft.points[draft.points.length - 1];
      const bad = last && (last.x !== next.x || last.y !== next.y) ? faultOf(draft.net, last, next, [layer], draftWidth) : '';
      setNote(`${padLabel(next.index)}, ${board.nets[next.net].name}.${bad ? ` From here the track ${bad}.` : ''}`);
    } else if (key === 'Enter' || key === ' ') {
      const pad = board.pads.find((p) => (p.shape === 'circle'
        ? Math.hypot(at.x - p.x, at.y - p.y) <= p.w / 2
        : Math.abs(at.x - p.x) <= p.w / 2 && Math.abs(at.y - p.y) <= p.h / 2));
      actAt(at, pad ? pad.index : -1, pad || draft ? -1 : trackNear(at));
    } else if (key === 'v') {
      switchLayer(undefined, e.shiftKey);
    } else if (four && /^[1-4]$/.test(key)) {
      switchLayer(layers[Number(key) - 1]);
    } else if (key === 'Backspace' && draft) {
      if (draft.points.length <= 1) { setDraft(null); setNote('Track cancelled.'); }
      else {
        const points = draft.points.slice(0, -1);
        setDraft({ ...draft, points });
        drawOn(points[points.length - 1].layer);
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
  const pourStatus = (!pours ? ''
    : !pours.length ? ` · no ${notMade(routing!.pourNote).toLowerCase()}: ${routing!.pourNote}`
    : !four ? ` · ground pour ${mm(Math.round(pours[0].area))} mm² on ${board.nets[pours[0].net].name}`
    : pours.map((p) => ` · ${p.net === groundNet ? 'ground pour' : `${board.nets[p.net].name} plane`} ${mm(Math.round(p.area))} mm² on the ${nameOf(p.layer)} layer`).join('') + (routing!.pourNote ? ` · not made: ${routing!.pourNote}` : ''))
    + (routing?.byPlane ? ` · ${routing.byPlane} connection${routing.byPlane === 1 ? '' : 's'} made by a plane` : '')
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
      if (faultOf(draft.net, prev, p, via ? [...layers] : [p.layer], via ? viaD : draftWidth)) draftFaults.push({ a: prev, b: p, width: via ? viaD : draftWidth });
    });
    const last = draft.points[draft.points.length - 1];
    if (cursor && (cursor.x !== last.x || cursor.y !== last.y)) rubberFault = faultOf(draft.net, last, cursor, [layer], draftWidth);
  }
  const saidFault = useRef('');
  useEffect(() => {
    if (rubberFault && !saidFault.current && heard.current === said.current) setNoteText(`From here the track ${rubberFault}.`);
    saidFault.current = rubberFault;
  }, [rubberFault]);
  useEffect(() => { heard.current = said.current; });

  const banner = mode !== 'route' ? ''
    : draft ? `Route by hand · ${board.nets[draft.net].name} from ${padLabel(draft.startPad)} · ${nameOf(layer)} layer · ${draft.points.length - 1} point${draft.points.length === 2 ? '' : 's'} · pick a ${board.nets[draft.net].name} pad to finish${rubberFault ? ` · from here the track ${rubberFault}` : ''}`
    : `Route by hand · ${nameOf(layer)} layer · pick a pad to start, or a track to select it`;

  // What a set outline leaves wrong, said and not mended: the outline itself when it cannot be used, and the parts over its edge.
  const boardNotes: string[] = [
    ...(outlineRead.refused ? [`The stored outline is not used: ${outlineRead.refused}. The board is shown as the automatic rectangle; set the outline again under Board, or choose Automatic there.`] : []),
    ...board.overEdge.filter((e) => !board.noRoom.includes(e.ref)).map((e) => `${e.ref} ${e.how === 'outside' ? 'is outside the board' : 'lies across the board edge'}: move it onto the board, or make the outline larger.`),
    ...(board.noRoom.length ? [`${board.noRoom.join(', ')} found no room on the board and ${board.noRoom.length === 1 ? 'was' : 'were'} put beside it.`] : []),
  ];
  // While a handle is dragged: the outline it would give, its fault if it has one, and the handles where they would be.
  const draftFault = edgeDraft?.outline ? outlineFault(edgeDraft.outline) : '';
  const shownHandles = edgeDraft ? handlesOf(edgeDraft.outline, edgeDraft.holes) : handles;
  const shownHoles = edgeDraft ? edgeDraft.holes : board.holes;
  const grip = 9 / view.k;                         // a handle is 9 px across at any zoom
  const boardBanner = `Board · ${outlineSize(edgeDraft ? edgeDraft.outline : outlineSet)} · ${holeCount(shownHoles.length)}${handleNow ? ` · ${handleNow.label} picked` : ''}${draftFault ? ` · this cannot be stored: ${draftFault}` : ''}`;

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
        : mode === 'board'
          ? 'PCB view, setting the board outline and its mounting holes — drag a handle, or pick one with N and move it with the arrow keys'
          : 'PCB view — drag a part to move it, double-click to turn it, F turns the picked part over to the other side, wheel zooms, drag the board to pan'}
      aria-describedby={mode === 'route' ? 'pcb-route-keys' : mode === 'board' ? 'pcb-board-keys' : 'pcb-move-keys'}
      data-mode={mode}
      data-layer={nameOf(layer)}
      data-layers={layers.length}
      data-hidden={hidden.length ? hidden.map(nameOf).join(',') : undefined}
      data-off-layer={offLayer.length}
      data-draft={draft ? draft.points.length : 0}
      data-fixed={fixedCount}
      data-followed={copper ? `${followed.rerouted}/${followed.moved}/${followed.stretched}` : 'pending'}
      data-draft-fault={rubberFault || undefined}
      data-draft-faults={draftFaults.length}
      data-routed={copper ? `${routing!.routed}/${routing!.connections}` : 'pending'}
      data-check={copper ? (check!.ok ? 'pass' : 'fail') : 'pending'}
      data-pour={!copper || !pours ? 'off' : pours.length ? 'on' : 'none'}
      data-by-plane={routing?.byPlane || 0}
      data-selected={selectedPart ? selectedPart.ref : undefined}
      data-bottom={below.length}
      data-outline={outlineRead.refused ? 'refused' : shapeKind}
      data-holes={board.holes.length}
      data-over-edge={board.overEdge.length}
      data-handle={handleNow ? handleNow.id : undefined}
    >
      <svg className="pcb-svg">
        <defs>
          {/* A poured inner layer is hatched, each its own way, so that it is told from the other without colour. */}
          <pattern id="pcb-hatch-inner1" patternUnits="userSpaceOnUse" width="1.2" height="1.2" patternTransform="rotate(45)">
            <rect className="pcb-hatch-ground pcb-l-inner1" width="1.2" height="1.2" />
            <line className="pcb-hatch-line pcb-l-inner1" x1="0" y1="0.6" x2="1.2" y2="0.6" />
          </pattern>
          <pattern id="pcb-hatch-inner2" patternUnits="userSpaceOnUse" width="1.2" height="1.2">
            <rect className="pcb-hatch-ground pcb-l-inner2" width="1.2" height="1.2" />
            <circle className="pcb-hatch-dot pcb-l-inner2" cx="0.6" cy="0.6" r="0.22" />
          </pattern>
        </defs>
        <g transform={`translate(${view.x} ${view.y}) scale(${view.k})`}>
          <path className="pcb-outline" data-shape={shapeKind} d={pathOf(board.shape)} />
          {shownHoles.map((h, i) => (
            <circle key={i} className="pcb-hole" cx={h.x} cy={h.y} r={h.d / 2} />
          ))}
          {routing && (
            <g className="pcb-routed">
              {[...(pours || [])].sort((a, b) => layers.indexOf(b.layer) - layers.indexOf(a.layer)).map((pour, i) => (!shown(pour.layer) ? null : (
                <path
                  key={`pour${i}`}
                  className={`pcb-pour ${layerClass(pour.layer)}`}
                  style={copperLayer(pour.layer, layers)?.inner ? { fill: `url(#pcb-hatch-${pour.layer === INNER_LAYERS[0] ? 'inner1' : 'inner2'})` } : undefined}
                  data-net={board.nets[pour.net].name}
                  data-layer={nameOf(pour.layer)}
                  data-rects={pour.rects.length}
                  d={pour.rects.map((r) => `M${mm(r.x0)},${mm(r.y0)}H${mm(r.x1)}V${mm(r.y1)}H${mm(r.x0)}Z`).join('')}
                />
              )))}
              {/* From the bottom layer up: what is nearer the eye is drawn over what is further. */}
              {[...layers].reverse().map((side) => (!shown(side) ? null : routing.tracks.map((t, i) => (t.layer !== side ? null : (
                <path
                  key={`${side}-${i}`}
                  className={`pcb-copper ${layerClass(side)}${t.manual ? ' pcb-manual' : ''}${picked === i ? ' is-picked' : ''}`}
                  data-net={board.nets[t.net].name}
                  data-layer={nameOf(side)}
                  data-track={i}
                  data-manual={t.manual ? t.id : undefined}
                  style={{ strokeWidth: t.width }}
                  d={path(t.pts)}
                />
              )))))}
              {routing.tracks.map((t, i) => (t.manual && shown(t.layer) ? <path key={`m${i}`} className="pcb-manual-mark" d={path(t.pts)} /> : null))}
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
              {strays.length > 0 && stored.tracks.filter((t) => strays.includes(t.id)).map((t) => (
                <path key={`o${t.id}`} className="pcb-copper pcb-orphan" data-stray={offLayer.includes(t.id) ? 'layer' : 'net'} style={{ strokeWidth: t.width }} d={path(t.pts)} />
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
                  const through = padLayers(pad, board.layers).length === board.layers.length;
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
          {mode === 'board' && (
            <g className="pcb-handles">
              {edgeDraft?.outline && (edgeDraft.outline.kind === 'rect'
                ? <rect className={`pcb-outline-draft${draftFault ? ' is-fault' : ''}`} x={edgeDraft.outline.x} y={edgeDraft.outline.y} width={Math.max(0, edgeDraft.outline.w)} height={Math.max(0, edgeDraft.outline.h)} />
                : edgeDraft.outline.kind === 'circle'
                  ? <circle className={`pcb-outline-draft${draftFault ? ' is-fault' : ''}`} cx={edgeDraft.outline.cx} cy={edgeDraft.outline.cy} r={edgeDraft.outline.d / 2} />
                  : <polygon className={`pcb-outline-draft${draftFault ? ' is-fault' : ''}`} points={edgeDraft.outline.pts.map((q) => `${mm(q.x)},${mm(q.y)}`).join(' ')} />)}
              {!readOnly && !edgeDraft && midpointsOf(outlineSet).map((m) => (
                <circle key={`a${m.after}`} className="pcb-handle-add" data-add={m.after} cx={m.x} cy={m.y} r={grip * 0.4}><title>Add a corner here</title></circle>
              ))}
              {!readOnly && shownHandles.map((h) => (h.kind === 'hole'
                ? <circle key={h.id} className={`pcb-handle pcb-handle-hole${handle === h.id ? ' is-picked' : ''}`} data-handle={h.id} cx={h.x} cy={h.y} r={Math.max(shownHoles[Number(h.id.slice(1))].d / 2, grip * 0.6)}><title>{h.label}</title></circle>
                : <rect key={h.id} className={`pcb-handle pcb-handle-${h.kind}${handle === h.id ? ' is-picked' : ''}`} data-handle={h.id} x={h.x - grip / 2} y={h.y - grip / 2} width={grip} height={grip} rx={h.kind === 'move' || h.kind === 'rim' ? grip / 2 : 0}><title>{h.label}</title></rect>))}
            </g>
          )}
          {mode === 'route' && (
            <g className="pcb-drawing">
              {draftRuns.map((run, i) => (
                <path key={`d${i}`} className={`pcb-copper pcb-draft ${layerClass(run.layer)}`} data-layer={nameOf(run.layer)} style={{ strokeWidth: draftWidth }} d={path(run.pts)} />
              ))}
              {draftVias.map((p, i) => <circle key={`dv${i}`} className="pcb-via pcb-draft-via" cx={p.x} cy={p.y} r={(routing?.rules.viaDia || 0.8) / 2} />)}
              {draftFaults.map((f, i) => <line key={`df${i}`} className="pcb-draft-fault" style={{ strokeWidth: f.width }} x1={f.a.x} y1={f.a.y} x2={f.b.x} y2={f.b.y} />)}
              {draft && cursor && (
                <line
                  className={`pcb-rubber ${layerClass(layer)}${rubberFault ? ' is-fault' : ''}`}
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
                {!four && (
                  <button type="button" className="pcb-tool" data-tool="layer" onClick={() => { switchLayer(); backToBoard(); }} title="Change the layer you draw on; while drawing this drops a via (V)">
                    {`Layer: ${nameOf(layer)}`}
                  </button>
                )}
                {four && (
                  <span className="pcb-layer-pick" role="group" aria-label="Layer to draw on">
                    {layers.map((l, i) => (
                      <button
                        key={l}
                        type="button"
                        className="pcb-tool"
                        data-layer-pick={nameOf(l)}
                        aria-pressed={layer === l}
                        onClick={() => { switchLayer(l); backToBoard(); }}
                        title={`Draw on the ${nameOf(l)} copper layer${layerLook(l)} (${i + 1}); while drawing this drops a via. V goes to the next layer down`}
                      >
                        <svg className="pcb-key-line" viewBox="0 0 22 6" aria-hidden="true"><line className={`pcb-key-stroke ${layerClass(l)}`} x1="2" y1="3" x2="20" y2="3" /></svg>
                        {nameOf(l)}
                      </button>
                    ))}
                  </span>
                )}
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
            {strays.length > 0 && !readOnly && (
              <button
                type="button"
                className="pcb-tool"
                data-tool="orphans"
                onClick={() => commit(deleteStored(settled(), strays))}
                title={offLayer.length ? 'Hand-drawn copper on an inner layer of a board that now has two layers, or whose net is no longer on the board' : 'Hand-drawn copper whose net is no longer on the board'}
              >
                {`Delete ${strays.length} stray track${strays.length === 1 ? '' : 's'}`}
              </button>
            )}
            <button
              type="button"
              className="pcb-tool"
              data-tool="board"
              aria-pressed={mode === 'board'}
              disabled={readOnly}
              onClick={() => setMode(mode === 'board' ? 'move' : 'board')}
              title="Set the board's outline (automatic, a rectangle, a circle or a polygon) and its mounting holes"
            >
              Board
            </button>
            <button
              type="button"
              className="pcb-tool"
              aria-pressed={settings.pour}
              disabled={readOnly}
              onClick={togglePour}
              title={four
                ? 'Fill a layer with copper joined to the ground net: the inner layer under the top, unless other layers are chosen under Board'
                : 'Fill the free bottom layer with copper joined to the ground net'}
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
              <p id="pcb-route-keys" className="pcb-mode-keys">{four ? ROUTE_KEYS_FOUR : ROUTE_KEYS}</p>
            </div>
          )}
        </div>
      )}
      {mode === 'board' && board.parts.length > 0 && (
        <div className="pcb-mode pcb-board" data-testid="pcb-board" ref={panelRef}>
          <p className="pcb-mode-now mono" data-testid="pcb-board-now">{boardBanner}</p>
          <div className="pcb-board-row" role="group" aria-label="Board outline">
            {(['auto', 'rect', 'circle', 'polygon'] as ShapeKind[]).map((k) => (
              <button key={k} type="button" className="pcb-tool" data-shape={k} aria-pressed={!outlineRead.refused && shapeKind === k} disabled={readOnly} onClick={() => chooseShape(k)}>
                {SHAPE_NAME[k]}
              </button>
            ))}
          </div>
          <div className="pcb-board-row" role="group" aria-label="Copper layers">
            <span className="pcb-row-name" aria-hidden="true">Copper layers</span>
            {([2, 4] as const).map((n) => (
              <button
                key={n}
                type="button"
                className="pcb-tool"
                data-layers={n}
                aria-pressed={layers.length === n}
                disabled={readOnly}
                onClick={() => setLayerCount(n)}
                title={n === 4 ? 'Top, two inner layers and bottom; vias and through-hole pads go through all four' : 'Top and bottom'}
              >
                {n === 4 ? 'Four layers' : 'Two layers'}
              </button>
            ))}
          </div>
          {askTwo && (
            <div className="pcb-board-row" role="group" aria-label="Go back to two copper layers">
              <button type="button" className="pcb-tool" data-tool="two-confirm" onClick={() => setLayerCount(2, true)}>Go to two layers and keep the inner tracks stored</button>
              <button type="button" className="pcb-tool" data-tool="two-cancel" onClick={() => { setAskTwo(false); setBoardNote('Kept as it is: four layers.'); backToBoard(); }}>Stay on four layers</button>
            </div>
          )}
          {four && (
            <div className="pcb-board-row" role="group" aria-label="Ground pour and supply plane">
              <span className="pcb-row-name" aria-hidden="true">Ground pour on</span>
              {layers.filter((l) => l !== layers[0]).map((l) => (
                <button
                  key={l}
                  type="button"
                  className="pcb-tool"
                  data-pour-layer={nameOf(l)}
                  aria-pressed={pourOn.includes(l)}
                  aria-label={`Ground pour on the ${nameOf(l)} layer`}
                  disabled={readOnly}
                  onClick={() => togglePourLayer(l)}
                >
                  {nameOf(l)}
                </button>
              ))}
              <label className="pcb-field">
                <span>Supply plane</span>
                <select
                  data-field="plane"
                  value={planeNow ? planeNow.id : ''}
                  disabled={readOnly}
                  aria-label="Net of the supply plane on an inner layer"
                  onChange={(e) => setPlane(e.target.value)}
                >
                  <option value="">none</option>
                  {planeNets.map((n) => <option key={n.id} value={n.id}>{n.name}</option>)}
                </select>
                {planeMade && <span data-testid="pcb-plane-layer">{`on ${nameOf(planeMade.layer)}`}</span>}
              </label>
            </div>
          )}
          {askAuto && (
            <div className="pcb-board-row" role="group" aria-label="Go back to the automatic outline">
              <button type="button" className="pcb-tool" data-tool="auto-confirm" onClick={backToAutomatic}>Remove the outline and holes I set</button>
              <button type="button" className="pcb-tool" data-tool="auto-cancel" onClick={() => { setAskAuto(false); setBoardNote('Kept as it is.'); }}>Keep them</button>
            </div>
          )}
          {outlineSet && (
            <div className="pcb-board-row" role="group" aria-label="Size of the outline">
              {outlineSet.kind === 'rect' && <MmField label="Width" field="w" value={outlineSet.w} disabled={readOnly} onSet={(v) => setSize('w', v)} />}
              {outlineSet.kind === 'rect' && <MmField label="Height" field="h" value={outlineSet.h} disabled={readOnly} onSet={(v) => setSize('h', v)} />}
              {outlineSet.kind === 'circle' && <MmField label="Diameter" field="d" value={outlineSet.d} disabled={readOnly} onSet={(v) => setSize('d', v)} />}
              {outlineSet.kind !== 'circle' && <MmField label="Corner radius" field="r" value={outlineSet.r || 0} disabled={readOnly} onSet={(v) => setSize('r', v)} />}
            </div>
          )}
          <div className="pcb-board-row" role="group" aria-label="Mounting holes and corners">
            <button type="button" className="pcb-tool" data-tool="add-hole" disabled={readOnly} onClick={addHole} title="Add a 3.2 mm mounting hole in the middle of the board, then move it (H)">Add hole</button>
            {pickedHole >= 0 && <MmField label={`Hole ${pickedHole + 1} diameter`} field="hole" value={holesNow[pickedHole].d} disabled={readOnly} onSet={setHoleSize} />}
            {handleNow?.kind === 'vertex' && (
              <button type="button" className="pcb-tool" data-tool="add-corner" disabled={readOnly} onClick={() => { backToBoard(); addCornerAfter(Number(handleNow.id.slice(1))); }} title="Add a corner in the middle of the side after the picked corner (A)">Add corner</button>
            )}
            {(handleNow?.kind === 'vertex' || handleNow?.kind === 'hole') && (
              <button type="button" className="pcb-tool" data-tool="remove-handle" disabled={readOnly} onClick={removePickedHandle} title="Remove the picked corner or hole (Delete)">{handleNow.kind === 'hole' ? 'Delete hole' : 'Delete corner'}</button>
            )}
          </div>
          <p className="pcb-mode-note" role="status" aria-live="polite" data-testid="pcb-board-note">{boardNote}</p>
          <p id="pcb-board-keys" className="pcb-mode-keys">{BOARD_KEYS}</p>
        </div>
      )}
      <div className="pcb-legend mono">
        <span className="pcb-layer-keys" role="group" aria-label="Copper layers shown">
          {layers.map((l, i) => (
            <span key={l} className="pcb-layer-slot">
              {i > 0 && <span aria-hidden="true"> · </span>}
              <button
                type="button"
                className="pcb-layer-key"
                data-show-layer={nameOf(l)}
                aria-pressed={shown(l)}
                aria-label={`Show the ${nameOf(l)} copper layer${layerLook(l)}`}
                title={`${shown(l) ? 'Hide' : 'Show'} the ${nameOf(l)} copper layer${layerLook(l)}`}
                onClick={() => toggleShown(l)}
              >
                <svg className="pcb-key-line" viewBox="0 0 22 6" aria-hidden="true"><line className={`pcb-key-stroke ${layerClass(l)}`} x1="2" y1="3" x2="20" y2="3" /></svg>
                {`${nameOf(l)} copper`}
              </button>
            </span>
          ))}
        </span>
        <span aria-hidden="true"> · dashed = not routed · {mode === 'route' ? 'pick a pad to draw a track, drag to pan' : mode === 'board' ? 'drag a handle to reshape the board' : below.length > 0 ? 'dashed outline = part on the bottom' : 'drag a part to move it, double-click to turn it'}</span>
      </div>
      <p className="sr-only" role="status" aria-live="polite" data-testid="pcb-layer-note">{layerNote}</p>
      {status && <p className="pcb-status mono" role="status" data-testid="pcb-status">{status}{pourStatus}{followStatus}</p>}
      {(boardNotes.length > 0 || (check && !check.ok)) && (
        <div className="pcb-notes">
          {boardNotes.length > 0 && (
            <ul className="pcb-faults pcb-board-notes" data-testid="pcb-board-notes" aria-label="What the set outline leaves wrong">
              {boardNotes.map((text, i) => <li key={i}>{text}</li>)}
            </ul>
          )}
          {check && !check.ok && (
            <ul className="pcb-faults" data-testid="pcb-faults" aria-label="Problems the copper check found">
              {check.violations.slice(0, 3).map((v, i) => <li key={i}>{v.text}</li>)}
              {check.count > 3 && <li>{`and ${check.count - 3} more`}</li>}
            </ul>
          )}
        </div>
      )}
      {mode === 'move' && (
        <>
          <p className="sr-only" role="status" aria-live="polite" data-testid="pcb-part-note">{partNote}</p>
          <p id="pcb-move-keys" className="sr-only">{MOVE_KEYS}</p>
        </>
      )}
      <span className="sr-only">{`Board outline: ${outlineSize(outlineSet)}, ${holeCount(board.holes.length)}${boardNotes.length ? `. ${boardNotes.join(' ')}` : ''}.`}</span>
      <span className="sr-only">{`Copper layers, from the top down: ${layers.map(nameOf).join(', ')}${hidden.length ? `; not shown: ${hidden.map(nameOf).join(', ')}` : ''}${offLayer.length ? `. ${offLayer.length} stored track${offLayer.length === 1 ? ' is' : 's are'} on an inner layer the board no longer has` : ''}.`}</span>
      <span className="sr-only">{`PCB: ${board.parts.length} parts with footprints${below.length ? ` (${below.length} on the bottom side: ${below.map((p) => p.ref).join(', ')})` : ''}, ${board.nets.length} nets`}</span>
    </div>
  );
}
