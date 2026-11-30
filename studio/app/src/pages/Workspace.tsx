// Workspace frame (P4a): spec §10.1 regions — 48px top bar (project menu,
// inline name edit, Saving indicator, tab group, Checks/agent chips,
// presence, Share, account), resizable Agent dock (300–560) and panels dock
// (260–480) collapsing to rails, canvas, 28px status bar (coords, units,
// layer, grid/snap, zoom, DRC, connection, collaborators). Focus mode
// Ctrl+\. Under 1280×720 the frame becomes a read-only viewer.
// P4b: the canvas column hosts the interactive CanvasStage (tool pill, zoom,
// marquee, snapping, cross-probe, §10.9 context menu).
// P4c: the panels dock holds Library + Objects tabs with the Inspector
// beside/below them (§10.1, §10.5–10.8); agent/checks content in P4d.
import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ApiError } from '../api';
import { api } from '../api';
import type { Project } from '../api';
import { useSession } from '../session';
import { navigate } from '../router';
import { relTime, modeLabel } from '../util';
import { deniedCopy, degradedInfo, loadKind } from '../states';
import { loadFrame, saveFrame } from '../prefs';
import type { FramePrefs } from '../prefs';
import CanvasStage from '../canvas/CanvasStage';
// P7c: the Layers/Stackup panel joins the dock (§10.13).
import LayersPanel from '../panels/LayersPanel';
// P7: the PCB + 3D stages ship in their own chunks — the main bundle stays
// under the 120 kB gz budget and they only load when their tab opens.
const PcbStage = lazy(() => import('../canvas/PcbStage'));
// P11 §3.15: the breadboard view — the bench's physical rendering.
const BreadStage = lazy(() => import('../canvas/BreadStage'));
// P12b §6: the Code view — Blockly blocks → C++ → the compile service.
const CodeStage = lazy(() => import('../canvas/CodeStage'));
const ThreeView = lazy(() => import('../canvas/ThreeView'));
// P7d: the Design rules dialog joins the lazy chunks — it only loads when
// someone actually opens it.
const RulesDialog = lazy(() => import('../panels/RulesDialog'));
const BomDialog = lazy(() => import('../panels/BomDialog'));
const SimDialog = lazy(() => import('../panels/SimDialog'));
// P9a: version history (§9.5) + export (§9.6) ride the same lazy-chunk rule.
const HistoryDialog = lazy(() => import('../panels/VersionHistoryDialog'));
const ExportDialog = lazy(() => import('../panels/ExportDialog'));
import { ALL_LAYER_IDS, listComps, refdesMap, stackOf } from '../canvas/model';
import { mergeChecks } from '../canvas/rules';
import type { Design } from '../canvas/model';
import type { CNetConn } from '../canvas/model';
import { onSelect, selectFrom } from '../selectbus';
import { fireBurst } from '../burst';
import type { ValidationRow } from '../api';
// P7 code-split: the agent dock is 22 kB of source — it joins the PCB/3D
// stages outside the index chunk so the main bundle fits its 120 kB gz cap.
const AgentDock = lazy(() => import('../components/AgentDock'));
import ChecksPanel from '../components/ChecksPanel';
// P10c: the Run lifecycle (§5.1) + the solved part states (§3.2) — zustand
// (the plan's §13 pick) holds the live sim state; the design.json is untouched.
import { useSim, SIM_SPEEDS } from '../canvas/simstore';
import type { PartSimState, SimFault } from '../canvas/simstore';
import { ledBrightness, resistorHeat, ledFaultText, ledFixPrompt } from '../canvas/partstate';
import { blocksToCpp } from '../canvas/codegen';
import { roleOf, solveDc } from '../canvas/solver';
import type { PinSource } from '../canvas/solver';
// §5.4 — the Live controls tray: a card per controllable part while Running.
const ControlCards = lazy(() => import('../canvas/ControlCards'));
// P13: the physical probe — its connection belongs to the workspace, not the panel.
import ProbePanel from '../canvas/ProbePanel';
import SettingsDialog from '../panels/SettingsDialog';
import { probe, useProbe } from '../canvas/probelink';
import { checkKey } from '../components/ChecksPanel';
import type { Waiver } from '../components/ChecksPanel';
import ObjectsTree from '../panels/ObjectsTree';
import Inspector from '../panels/Inspector';
import LibraryPanel from '../panels/LibraryPanel';
import OverflowMenu from '../components/OverflowMenu';
import Resizer from '../components/Resizer';
import Dialog from '../components/Dialog';
import { useToast } from '../components/Toast';

type LoadState = 'loading' | 'ok' | 'missing' | 'denied' | 'offline' | 'err';
type SaveState = 'idle' | 'saving' | 'saved';

const RAIL = 48;
const LEFT = { min: 300, max: 560 };
const RIGHT = { min: 260, max: 480 };
const LIB_MAX = 640;      // Library's temporary widen (§10.1)
const TABS_ROOMY = 372;   // below this dock width the five panel tabs tighten up
const EDIT_W = 1280;
const EDIT_H = 720;

export default function Workspace({ id }: { id: string }) {
  const { user, signOut } = useSession();
  const toast = useToast();
  const [state, setState] = useState<LoadState>('loading');
  const [loadStatus, setLoadStatus] = useState<number | undefined>();   // failing response (P8a)
  const [project, setProject] = useState<Project | null>(null);
  const [editingName, setEditingName] = useState(false);
  const [draft, setDraft] = useState('');
  const [notes, setNotes] = useState('');
  const [saveState, setSaveState] = useState<SaveState>('idle');
  const [saveError, setSaveError] = useState('');
  const [frame, setFrame] = useState<FramePrefs>(() => loadFrame());
  const [small, setSmall] = useState(
    () => window.innerWidth < EDIT_W || window.innerHeight < EDIT_H,
  );
  const [vw, setVw] = useState(() => window.innerWidth);   // split-layout breakpoint
  const [panelSel, setPanelSel] = useState<string[]>([]);  // selection mirrored from the canvas (P4c)
  const [inspFocus, setInspFocus] = useState(0);           // Enter in Objects → focus the Inspector
  const [coords, setCoords] = useState('0.0, 0.0');
  const [zoomPct, setZoomPct] = useState(100);
  const [agentPrompt, setAgentPrompt] = useState('');   // seed handed to AgentDock
  const [publishing, setPublishing] = useState(false);  // P5b gallery toggle
  const [view, setView] = useState<'schematic' | 'bread' | 'pcb' | '3d' | 'code'>('schematic');   // P7 tabs + P11 breadboard + P12b code
  const [online, setOnline] = useState(() => navigator.onLine);
  // P4d — Checks (§10.11): rows/loading live here so the top-bar counts and
  // the status-bar DRC chip can mirror the panel without prop-drilling up.
  const [checkRows, setCheckRows] = useState<ValidationRow[] | null>(null);
  const [checksLoading, setChecksLoading] = useState(false);
  const [checksSeq, setChecksSeq] = useState(0);          // bumps re-run the panel
  const [waivers, setWaivers] = useState<Waiver>({});      // browser-local (P4d)
  const [showShortcuts, setShowShortcuts] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [showRules, setShowRules] = useState(false);   // Design rules dialog (P7d §10.7)
  const [showBom, setShowBom] = useState(false);       // Bill of materials dialog (P7e §10.12)
  const [showSim, setShowSim] = useState(false);       // Simulation dialog (P7f §10.14)
  const [showHistory, setShowHistory] = useState(false); // Version history dialog (P9a §9.5)
  const [showExport, setShowExport] = useState(false);   // Export dialog (P9a §9.6)
  // P9a §9.5: revision preview — while set, every display surface below reads
  // the snapshot (shownDesign) instead of the saved board; the saved board is
  // untouched until a restore replaces it properly (server-side, new revision).
  const [preview, setPreview] = useState<{ rev: number; design: Design } | null>(null);
  const previewRef = useRef(preview);
  useEffect(() => { previewRef.current = preview; }, [preview]);
  const [restoredBanner, setRestoredBanner] = useState<{ rev: number; now: number } | null>(null);
  const shownDesign = preview ? preview.design : project?.design;
  // P10c §5.1: the Run lifecycle — the zustand store holds the live state.
  const simPhase = useSim((s) => s.phase);
  const simMs = useSim((s) => s.simMs);
  const simStates = useSim((s) => s.states);
  const simFaults = useSim((s) => s.faults);
  const simIgnored = useSim((s) => s.ignored);
  const [simVolts, setSimVolts] = useState<Record<string, number>>({});
  // P15 §7 — the MCU's live pin levels (partId|pinId → 'hi'/'lo'), so the
  // schematic's pins glow their rail colour while a program runs.
  const [pinLevels, setPinLevels] = useState<Record<string, 'hi' | 'lo'>>({});
  const lastReason = useRef('');   // dedupes the solve-failure toast (§5.3.1)
  const canvasRef = useRef<HTMLElement>(null);
  const frameRef = useRef<FramePrefs>(frame);   // sync mirror: keeps handlers pure (no side effects in updaters)
  const saveSeq = useRef(0);                    // only the newest PATCH may apply its response

  // Frame layout is per-user — re-key once identity resolves (edits happen
  // long after boot, so the anon→user swap can't clobber a live drag).
  useEffect(() => {
    const f = loadFrame(user?.id);
    frameRef.current = f;
    setFrame(f);
  }, [user?.id]);
  useEffect(() => { frameRef.current = frame; }, [frame]);

  const patchFrame = useCallback((patch: Partial<FramePrefs>) => {
    const next = { ...frameRef.current, ...patch };
    frameRef.current = next;
    setFrame(next);
    saveFrame(user?.id, next);
  }, [user?.id]);

  // Resizer path: ref updates synchronously so a keyboard nudge's immediate
  // commit saves the NEW width (state alone would still be stale).
  const setDockWidth = useCallback((side: 'left' | 'right', w: number) => {
    const next = { ...frameRef.current, [side === 'left' ? 'leftW' : 'rightW']: w } as FramePrefs;
    frameRef.current = next;
    setFrame(next);
  }, []);
  const commitFrame = useCallback(() => saveFrame(user?.id, frameRef.current), [user?.id]);

  // Library may temporarily widen the dock to 640 px by dragging (§10.1);
  // it snaps back to the 480 max on dock blur, on rail collapse and when
  // another panel tab opens.
  const clampWide = useCallback(() => {
    if (frameRef.current.rightW > RIGHT.max) patchFrame({ rightW: RIGHT.max });
  }, [patchFrame]);
  useEffect(() => {
    if (frame.rightW > RIGHT.max && (frame.panel !== 'library' || frame.rightRail)) clampWide();
  }, [frame.rightW, frame.panel, frame.rightRail, clampWide]);
  // …and on focusout: focus landing outside the dock (or its resizer) means
  // the widen was a temporary Library look-around — snap it back (§10.1).
  useEffect(() => {
    const onOut = (e: FocusEvent) => {
      const next = e.relatedTarget as HTMLElement | null;
      if (!next || !next.closest) return;
      if (next.closest('.dock-right') || next.closest('.ws-resizer[aria-label="Resize panels dock"]')) return;
      clampWide();
    };
    document.addEventListener('focusout', onOut);
    return () => document.removeEventListener('focusout', onOut);
  }, [clampWide]);

  // Design history (P7) — full-snapshot undo/redo. Declared above `load`
  // because every project fetch resets the stack.
  const hist = useRef<{ stack: Design[]; index: number }>({ stack: [], index: -1 });
  const [histInfo, setHistInfo] = useState({ undo: false, redo: false });

  const load = useCallback(async () => {
    setState('loading');
    try {
      const { project } = await api.get(id);
      setProject(project);
      setDraft(project.name);
      setNotes(project.description || '');
      hist.current = { stack: [project.design], index: 0 };
      setHistInfo({ undo: false, redo: false });
      setPreview(null);          // a fresh board never stays mid-preview (P9a)
      setRestoredBanner(null);
      setState('ok');
    } catch (e: any) {
      const status = e instanceof ApiError ? e.status : undefined;
      setLoadStatus(status);
      // P8a §10.19: 401/403 → permission-limited, no response → offline,
      // everything else → the generic error with Retry.
      if (status) setState(loadKind(status));
      else setState(navigator.onLine ? 'err' : 'offline');
    }
  }, [id]);

  useEffect(() => { load(); }, [load]);

  // A failed load retries itself the moment the connection comes back.
  useEffect(() => {
    if (state !== 'err' && state !== 'offline') return;
    const on = () => load();
    window.addEventListener('online', on);
    return () => window.removeEventListener('online', on);
  }, [state, load]);

  // Viewport guard: editing wants ≥1280×720 — smaller becomes read-only.
  useEffect(() => {
    const onResize = () => {
      setSmall(window.innerWidth < EDIT_W || window.innerHeight < EDIT_H);
      setVw(window.innerWidth);
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  // Connection chip.
  useEffect(() => {
    const on = () => setOnline(true);
    const off = () => setOnline(false);
    window.addEventListener('online', on);
    window.addEventListener('offline', off);
    return () => { window.removeEventListener('online', on); window.removeEventListener('offline', off); };
  }, []);

  // Focus mode — Ctrl+\ (also Ctrl+Shift+\ on some layouts).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && (e.key === '\\' || e.key === '|')) {
        e.preventDefault();
        const focus = !frameRef.current.focus;
        patchFrame({ focus });
        toast(focus ? 'Focus mode on — ⌘\\ to exit' : 'Focus mode off');
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [patchFrame, toast]);

  // `?` opens the shortcuts sheet (spec §9.10), unless typing in a field.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== '?') return;
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
      setShowShortcuts(true);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const save = useCallback(async (
    patch: { name?: string; description?: string; design?: Design },
    fallback: string,
  ) => {
    const seq = ++saveSeq.current;
    setSaveState('saving');
    setSaveError('');
    try {
      const { project } = await api.patch(id, patch);
      if (seq === saveSeq.current) setProject(project);
      setSaveState('saved');
      return true;
    } catch (e: any) {
      setSaveState('idle');
      setSaveError(e?.message || fallback);
      toast(e?.message || fallback, 'error');
      return false;
    }
  }, [id, toast]);

  // Design history (P7): every canvas/agent application pushes one snapshot;
  // undo/redo walks the stack and persists WITHOUT pushing, so history never
  // forks silently. Capped at 50 steps.
  const pushHistory = useCallback((next: Design) => {
    const h = hist.current;
    h.stack = [...h.stack.slice(0, h.index + 1), next];
    if (h.stack.length > 50) h.stack.shift();
    h.index = h.stack.length - 1;
    setHistInfo({ undo: h.index > 0, redo: h.index < h.stack.length - 1 });
  }, []);

  // Canvas mutations (P4b): apply optimistically so drags feel immediate,
  // then persist — the response reconciles once no newer save has started.
  const applyDesign = useCallback((next: Design) => {
    // P9a backstop: every edit surface is readOnly while previewing a
    // revision; if a path still lands here, refuse rather than quietly
    // overwriting the saved board with a snapshot edit.
    if (previewRef.current) {
      toast(`Viewing revision ${previewRef.current.rev} — exit the preview to edit`, 'error');
      return;
    }
    setProject((p) => (p ? { ...p, design: next } : p));
    pushHistory(next);
    void save({ design: next }, 'Could not save the canvas');
  }, [save, pushHistory, toast]);

  // Agent approvals (P4d): apply, AWAIT the save, then refresh the checks —
  // the validate endpoint reads the stored design, so a fire-and-forget save
  // would race it and re-report the pre-apply findings.
  const applyAgentDesign = useCallback((next: Design) => {
    if (previewRef.current) return;   // read-only during revision preview (P9a)
    setProject((p) => (p ? { ...p, design: next } : p));
    pushHistory(next);
    void (async () => {
      const ok = await save({ design: next }, 'Could not save the agent’s changes');
      if (ok) setChecksSeq((n) => n + 1);
    })();
  }, [save, pushHistory]);

  // Time travel — guarded by `small` (read-only viewport) so an undo can
  // never fire a PATCH the session wouldn't otherwise make.
  const timeTravel = useCallback((dir: -1 | 1) => {
    const h = hist.current;
    const ni = h.index + dir;
    if (ni < 0 || ni >= h.stack.length || smallRef.current || previewRef.current) return;
    h.index = ni;
    const d = h.stack[ni];
    setProject((p) => (p ? { ...p, design: d } : p));
    setHistInfo({ undo: h.index > 0, redo: h.index < h.stack.length - 1 });
    void save({ design: d }, 'Could not save the canvas');
  }, [save]);

  // P9a §9.5: server-side restore — the snapshot becomes the design, a new
  // revision records the restore, and the spec's confirm banner announces it.
  // Returns '' on success (the dialog then closes itself) or the error text.
  const restoreRev = useCallback(async (rev: number): Promise<string> => {
    try {
      const { project: updated } = await api.restoreRevision(id, rev);
      setProject(updated);
      pushHistory(updated.design);
      setPreview(null);
      setRestoredBanner({ rev, now: updated.revision });
      setShowHistory(false);
      toast(`Restored revision ${rev} — the board is now revision ${updated.revision}`);
      return '';
    } catch (e: any) {
      return e?.message || 'Could not restore that revision.';
    }
  }, [id, pushHistory, toast]);


  // ⌘Z / Ctrl+Z — undo; ⇧⌘Z, Ctrl+Y or ⌘⇧Z — redo. Skips while typing so
  // fields keep their native text undo; the stage never claims ⌘Z.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey)) return;
      const k = e.key.toLowerCase();
      const redo = k === 'y' || (k === 'z' && e.shiftKey);
      const undo = k === 'z' && !e.shiftKey;
      if (!undo && !redo) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
      e.preventDefault();
      timeTravel(redo ? 1 : -1);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [timeTravel]);

  // ── Panel ↔ canvas selection sync (P4c) ─────────────────────────────────
  // Panels dispatch 'panel' events; the canvas echoes with 'canvas' and we
  // mirror that. CanvasStage owns the real selection.
  useEffect(() => onSelect((d) => {
    if (d.source === 'canvas') setPanelSel(d.ids);
  }), []);

  const refdes = useMemo(
    () => refdesMap(listComps(shownDesign)),
    [shownDesign],
  );

  // P8a §10.19 — degraded large project: past DEGRADED_AT objects the status
  // bar says so and the document carries a flag CSS uses to cut stage
  // transitions, so panning a wall of geometry stays smooth.
  const degraded = useMemo(() => degradedInfo(shownDesign), [shownDesign]);
  useEffect(() => {
    if (degraded.on) document.documentElement.dataset.board = 'large';
    else delete document.documentElement.dataset.board;
    return () => { delete document.documentElement.dataset.board; };
  }, [degraded.on]);

  // Stackup → canvas layer state (P7c §10.13). Sets are stable per design
  // revision; the canvas only re-renders when the design itself changes.
  // Hidden = any model layer id that the stackup doesn't currently carry as
  // visible — that covers both an eye-toggle AND an orphan (an object on a
  // layer a smaller preset dropped), which is exactly what the panel's
  // warning promises. Ids outside the vocabulary never hide.
  const stack = useMemo(() => stackOf(shownDesign), [shownDesign]);

  // ── P10c: the Run lifecycle (§5.1) ──────────────────────────────────────
  // Start solves the DC operating point of the board AS SHOWN (button parts
  // overridden by the live pressed map — §5.2 controls are transient, the
  // saved design is untouched), builds the per-part visual states (§3.2/§3.18)
  // and the §5.3.1 fault banner entries; the button toggle re-solves live.
  const solveNow = useCallback(() => {
    if (!project) return;
    const pressed = useSim.getState().pressed;
    const comps = listComps(project.design);
    const simDesign: Design = {
      ...project.design,
      components: comps.map((c) => (roleOf(c) === 'switch' && c.id in pressed
        ? { ...c, value: pressed[c.id] ? 'closed' : '' }
        : c)),
    };
    // P12b §6: a driven MCU pin is a real source — HIGH clamps its net to 5 V,
    // LOW to 0 V; the worker's pin states re-solve the board every blink edge.
    const pinStates = useSim.getState().pinStates;
    const pinVolts = useSim.getState().pinVolts;
    // §5.4 — the live controls (the pot's wiper) shadow the saved properties.
    const ctrlMap = useSim.getState().controls;
    const controls = Object.entries(ctrlMap).map(([k, value]) => {
      const [comp, control] = k.split('|');
      return { comp, control: control || 'wiper', value };
    });
    const mcu = comps.find((c) => roleOf(c) === 'mcu');
    const pinSources: PinSource[] = mcu
      ? [
          ...Object.entries(pinStates).map(([pin, high]) => ({ comp: mcu.id, pin, volts: high ? 5 : 0 })),
          // §4.5b — a PWM pin's average level (duty/255 × Vcc). This shadows
          // the boolean entry for the same pin: analogWrite() drives the timer,
          // not the port latch, so the DC value is the honest drive.
          ...Object.entries(pinVolts).map(([pin, volts]) => ({ comp: mcu.id, pin, volts })),
        ]
      : [];
    const r = solveDc(simDesign, refdes, { pinSources, controls });
    if (!r.ok) {
      // A structural open (the button at rest in the only path) is a VALID
      // running state — all parts idle, the reason toasted once. The sim keeps
      // running: pressing the button completes the circuit and lights the LED.
      useSim.getState().applyResult({}, []);
      setSimVolts({});
      setPinLevels({});
      if (lastReason.current !== r.reason) { lastReason.current = r.reason; toast(r.reason, 'error'); }
      return;
    }
    lastReason.current = '';
    const ignored = useSim.getState().ignored;
    const states: Record<string, PartSimState> = {};
    const faults: SimFault[] = [];
    for (const d of r.devices) {
      const comp = comps.find((c) => (refdes.get(c.id) || c.name || c.id) === d.ref || c.id === d.ref);
      if (!comp) continue;
      // A transistor's or a MOSFET's current is no LED's: it lights nothing
      // and is held to no LED limit.
      if (d.kind === 'bjt' || d.kind === 'mosfet') { states[comp.id] = { ref: d.ref, kind: d.kind, amps: d.amps }; continue; }
      const st = ledBrightness(d.amps);
      states[comp.id] = { ref: d.ref, kind: d.kind, amps: d.amps, led: st.state };
      if (st.state === 'overcurrent' && !ignored.includes(d.ref)) {
        // The banner speaks the refdes the canvas shows; the agent hand-off
        // names the part, which is what the agent can look up on the board.
        faults.push({ ref: d.ref, text: ledFaultText(d.ref, d.amps), prompt: ledFixPrompt(comp.name || d.ref, d.amps) });
      }
    }
    for (const pc of r.partCurrents) {
      const comp = comps.find((c) => (refdes.get(c.id) || c.name || c.id) === pc.ref || c.id === pc.ref);
      if (!comp) continue;
      const heat = resistorHeat(pc.amps, pc.ohms ?? 0);
      const prev = states[comp.id] || { ref: pc.ref, kind: pc.kind, amps: pc.amps };
      states[comp.id] = { ...prev, amps: pc.amps, resistor: heat.state, watts: heat.watts };
    }
    const volts: Record<string, number> = {};
    for (const n of r.nodes) volts[n.net] = n.volts;
    setSimVolts(volts);
    // §4.5b — the analog pins read the solved node voltages: find the net each
    // A-pin is wired to and post its volts to the MCU's ADC. A pin wired to
    // nothing reads 0 V (pulled nowhere, like a floating Uno input ≈ noise).
    const analogVolts: Record<string, number> = {};
    if (mcu) {
      for (const net of (project?.design.nets || [])) {
        const hit = net.connections.find((c: CNetConn) => c.componentId === mcu.id && /^A[0-5]$/i.test(String(c.pinId || '')));
        if (hit) {
          const pin = String(hit.pinId).toUpperCase();
          const key = net.name || net.id;
          if (typeof volts[key] === 'number') analogVolts[pin] = volts[key];
        }
      }
    }
    if (Object.keys(analogVolts).length) {
      useSim.getState().setAnalogVolts(analogVolts);
      mcuWorkerRef.current?.postMessage({ type: 'analog', volts: analogVolts });
    }
    // P15 §7 — the live pin levels for the schematic's pin LEDs. A PWM pin's
    // average level counts as driven; anything above half Vcc reads high.
    if (mcu) {
      const lv: Record<string, 'hi' | 'lo'> = {};
      for (const pin of Object.keys({ ...pinStates, ...pinVolts })) {
        const v = pinVolts[pin];
        const hi = typeof v === 'number' ? v > 2.5 : !!pinStates[pin];
        lv[`${mcu.id}|${pin}`] = hi ? 'hi' : 'lo';
      }
      setPinLevels(lv);
    } else {
      setPinLevels({});
    }
    useSim.getState().applyResult(states, faults);
  }, [project, refdes, toast]);

  // ── P12b §6: the MCU runs the compiled sketch in a module worker while the
  // sim runs — pin edges land in the zustand store and re-solve the board. ──
  const mcuWorkerRef = useRef<Worker | null>(null);
  const stopMcu = useCallback(() => {
    mcuWorkerRef.current?.terminate();
    mcuWorkerRef.current = null;
  }, []);
  const startMcu = useCallback(() => {
    const { programHex } = useSim.getState();
    const mcu = project ? listComps(project.design).find((c) => roleOf(c) === 'mcu') : undefined;
    if (!programHex || !mcu) return;
    stopMcu();
    try {
      const w = new Worker(new URL('../canvas/mcu.worker.ts', import.meta.url), { type: 'module' });
      mcuWorkerRef.current = w;
      w.onmessage = (e) => {
        const m = (e.data || {}) as { type?: string; simMs?: number; cycles?: number; pins?: Array<{ pin: string; high: boolean; volts?: number }>; line?: string; message?: string };
        if (m.type === 'tick') {
          if (typeof m.simMs === 'number') useSim.setState({ simMs: m.simMs });   // the MCU's virtual clock is authoritative (§4.4)
          if (m.pins?.length) {
            const st = useSim.getState();
            for (const p of m.pins) {
              if (typeof p.volts === 'number') st.setPinVolts(p.pin, p.volts);   // §4.5b — PWM DC level (duty/255 × Vcc)
              else st.setPin(p.pin, p.high);
            }
            solveNow();
          }
        } else if (m.type === 'serial') {
          // §4.5a — the sketch's Serial output lands in the monitor panel.
          useSim.getState().pushSerial(m.line || '');
        } else if (m.type === 'error') {
          toast(`The program crashed in the simulator: ${String(m.message || 'unknown').slice(0, 120)}`, 'error');
        }
      };
      w.postMessage({ type: 'start', hex: programHex, speed: useSim.getState().speed });
    } catch (err) {
      // Worker-less environments (SSR tests) simply run static — never block Run.
      toast(`The MCU could not start here (${String((err as Error).message || err).slice(0, 80)}) — the board still runs static.`, 'error');
    }
  }, [project, solveNow, stopMcu, toast]);

  // P15 §7 — a board loaded with blocks but no compiled hex runs static: the
  // MCU worker never starts, so its pins have nothing driving them and the
  // schematic's pin LEDs stay dark on Run. CodeStage only mounts on the code
  // tab, so the compile lives here, once per program (the store's hex is the
  // "already compiled" memo; a real edit re-compiles via the code tab button).
  const autoCompile = useCallback(async () => {
    if (!project) return;
    if (useSim.getState().programHex) return;
    // meta.blocks is Blockly's serialization save — { languageVersion, blocks:
    // [...] } — so it reaches blocksToCpp one level shallower than the
    // WorkspaceJson wrapper. Passing it as-is is the shape the stored program
    // actually has (the wrapper's .blocks.blocks read reported "no Arduino
    // program block" for a program that exists).
    const gen = blocksToCpp((project.design.meta || {}).blocks);
    if (!gen.ok || !gen.drivePins.length) return;
    const mcu = listComps(project.design).find((c) => roleOf(c) === 'mcu');
    if (!mcu) return;
    try {
      const r = await fetch('/api/studio/compile', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ source: gen.cpp }),
      });
      const j = (await r.json().catch(() => ({}))) as { ok?: boolean; hex?: string };
      if (r.ok && j.ok && j.hex) useSim.getState().setProgram(j.hex);
    } catch { /* a compile failure leaves the board running static — never block Run */ }
  }, [project]);

  const autoCompiled = useRef(false);
  useEffect(() => {
    // project is null on mount — load() is still in flight, and meta.blocks
    // arrives with it. Latching here would burn the single auto-compile and
    // leave the board running static, its pin LEDs dark on Run.
    if (autoCompiled.current || !project) return;
    autoCompiled.current = true;
    autoCompile();
  }, [autoCompile, project]);

  const runSim = useCallback(async () => {
    if (!project) return;
    // P15 §7 — the compile resolves asynchronously (~160 ms); a Run clicked
    // before it lands sees a null programHex and would start the MCU with no
    // program, so no pin ever toggles and the pin LEDs stay dark. Await it:
    // Run owns the program, and a failed compile falls back to static.
    await autoCompile();
    useSim.getState().start();
    solveNow();
    startMcu();
  }, [project, solveNow, startMcu, autoCompile]);

  const stopSim = useCallback(() => {
    useSim.getState().stop();
    setSimVolts({});
    stopMcu();
  }, [stopMcu]);

  // §4.4 — virtual-time scheduling: speed re-scales the MCU's cycles-per-tick,
  // pause/resume halt and re-arm its loop, step advances exactly one tick.
  const simSpeed = useSim((s) => s.speed);
  const setSimSpeed = useCallback((sp: 1 | 2 | 5 | 10) => {
    useSim.getState().setSpeed(sp);
    mcuWorkerRef.current?.postMessage({ type: 'speed', speed: sp });
  }, []);
  const pauseSim = useCallback(() => {
    useSim.getState().pause();
    mcuWorkerRef.current?.postMessage({ type: 'pause' });
  }, []);
  const resumeSim = useCallback(() => {
    useSim.getState().resume();
    mcuWorkerRef.current?.postMessage({ type: 'resume' });
  }, []);
  const stepSim = useCallback(() => {
    // §4.4 — advance exactly one virtual tick while paused: the wall interval
    // is torn down, so write the clock directly (tick() would no-op off-run).
    const st = useSim.getState();
    if (st.phase !== 'paused') return;
    useSim.setState({ simMs: st.simMs + 40 * st.speed });
    solveNow();
    mcuWorkerRef.current?.postMessage({ type: 'step' });
  }, [solveNow]);

  useEffect(() => () => stopMcu(), [stopMcu]);

  // §5.2: the button press is a live control — toggle + re-solve, no save.
  const toggleControl = useCallback((id: string) => {
    useSim.getState().togglePressed(id);
    solveNow();
  }, [solveNow]);


  // The sim clock (§5.1 "Simulator time 00:00:14"). §4.4: the store's own
  // interval is authoritative — it ticks virtual ms at the current speed, so
  // the clock advances on any board (an MCU's worker clock only refines it).
  // Paused holds: the interval is torn down and re-armed on resume.
  useEffect(() => {
    if (simPhase !== 'running') return;
    const STEP_MS = 40;
    const iv = setInterval(() => useSim.getState().tick(STEP_MS * useSim.getState().speed), STEP_MS);
    return () => clearInterval(iv);
  }, [simPhase]);

  // P13: the probe compares against the solve the canvas is showing. With the
  // simulation stopped there is no solve, so there is nothing to compare with.
  const probeLive = useProbe((s) => s.phase === 'on' && s.snap?.status === 'live');
  const probeDiverges = useProbe((s) => s.tally.diverges);
  const solving = (simPhase === 'running' || simPhase === 'paused') && Object.keys(simVolts).length > 0;
  useEffect(() => {
    if (project) probe.setContext(project.id, project.design, solving ? simVolts : null, refdes);
  }, [project, solving, simVolts, refdes]);
  useEffect(() => () => { void probe.disconnect(); }, []);

  // §5.2: physical-safe property edits (resistor value…) re-solve live.
  useEffect(() => {
    if (simPhase === 'running') solveNow();
  }, [project?.revision, simPhase, solveNow]);
  const hiddenLayers = useMemo(() => {
    const vis = new Set(stack.layers.filter((l) => l.visible).map((l) => l.id));
    return new Set(ALL_LAYER_IDS.filter((id) => !vis.has(id)));
  }, [stack]);
  const lockedLayers = useMemo(() => new Set(stack.layers.filter((l) => l.locked).map((l) => l.id)), [stack]);

  const selectFromPanel = useCallback((ids: string[], focus = false) => {
    setPanelSel(ids);
    selectFrom(ids, 'panel', focus);
    if (focus) {
      if (!frameRef.current.inspector) patchFrame({ inspector: true });
      setInspFocus((n) => n + 1);
    }
  }, [patchFrame]);

  // A fresh selection opens the Inspector (unless the user closed it for
  // this exact selection — the key comparison below catches that).
  const selKey = panelSel.join(',');
  const prevSelKey = useRef('');
  useEffect(() => {
    if (selKey && selKey !== prevSelKey.current && !frameRef.current.inspector) {
      patchFrame({ inspector: true });
    }
    prevSelKey.current = selKey;
  }, [selKey, patchFrame]);

  // Enter in the Objects tree focuses the Inspector itself (§10.5).
  useEffect(() => {
    if (!inspFocus) return;
    const t = window.setTimeout(() => document.getElementById('ws-inspector')?.focus(), 60);
    return () => window.clearTimeout(t);
  }, [inspFocus]);

  // Ctrl+L — open Library and focus its search (§10.17).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== 'l') return;
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
      e.preventDefault();
      if (frameRef.current.rightRail) patchFrame({ rightRail: false });
      if (frameRef.current.panel !== 'library') patchFrame({ panel: 'library' });
      window.setTimeout(() => document.querySelector<HTMLInputElement>('.lib-search')?.focus(), 60);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [patchFrame]);

  const handleCoords = useCallback((x: number, y: number) => {
    setCoords(`${x.toFixed(1)}, ${y.toFixed(1)}`);
  }, []);

  const handlePrompt = useCallback((prompt: string) => {
    setAgentPrompt(prompt);
  }, []);

  // ── Checks (P4d · §10.11) ─────────────────────────────────────────────────
  const projectRef = useRef<Project | null>(null);
  const smallRef = useRef(small);
  useEffect(() => { projectRef.current = project; }, [project]);
  useEffect(() => { smallRef.current = small; }, [small]);
  const runChecks = useCallback(async () => {
    const p = projectRef.current;
    if (!p || smallRef.current) return;
    setChecksLoading(true);
    try {
      const { validations } = await api.validate(p.id);
      setCheckRows(validations || []);
    } catch {
      setCheckRows([]);   // failed runs read as clean rather than blocking the dock
    } finally {
      setChecksLoading(false);
    }
  }, []);

  // Auto-run once per board load; the agent's approvals re-run via checksSeq.
  useEffect(() => { void runChecks(); }, [runChecks, project?.id]);
  // (checksSeq bumps from the agent-apply path are the refresh trigger now.)
  useEffect(() => { if (checksSeq > 0) runChecks(); }, [checksSeq, runChecks]);

  // Waivers are browser-local for P4d (they annotate the session, not the data).
  const waiveKey = `zs-checks-waivers:${user?.id || 'anon'}:${project?.id || ''}`;
  useEffect(() => {
    try { setWaivers(JSON.parse(localStorage.getItem(waiveKey) || '{}')); } catch { setWaivers({}); }
  }, [waiveKey]);
  const onWaive = useCallback((checkId: string, reason: string) => {
    setWaivers((w) => {
      const next = { ...w, [checkId]: reason };
      try { localStorage.setItem(waiveKey, JSON.stringify(next)); } catch { /* best-effort */ }
      return next;
    });
  }, [waiveKey]);
  const onUnwaive = useCallback((checkId: string) => {
    setWaivers((w) => {
      const next = { ...w };
      delete next[checkId];
      try { localStorage.setItem(waiveKey, JSON.stringify(next)); } catch { /* best-effort */ }
      return next;
    });
  }, [waiveKey]);

  // P7d: local rule findings (canvas/rules.ts) merge with the server's
  // validations for the tab badge, the DRC chip and the Checks panel.
  const checksAll = useMemo(
    () => mergeChecks(shownDesign, checkRows),
    [shownDesign, checkRows],
  );
  const checkCounts = useMemo(() => {
    const live = (checksAll || []).filter((r) => !waivers[checkKey(r)]);
    return {
      error: live.filter((r) => r.severity === 'error').length,
      warning: live.filter((r) => r.severity === 'warning').length,
      total: live.length,
    };
  }, [checksAll, waivers]);
  const drcText = small ? 'n/a' : checksAll === null ? 'n/a'
    : checksLoading ? '…' : checkCounts.error ? `DRC · ${checkCounts.error} err` : checkCounts.warning ? `DRC · ${checkCounts.warning} warn` : 'DRC · ok';

  const commitName = async () => {
    const name = draft.trim();
    setEditingName(false);
    if (!project || !name || name === project.name) { setDraft(project?.name || ''); return; }
    const ok = await save({ name }, 'Rename failed');
    if (ok) toast('Renamed');
    else setDraft(project.name);
  };

  const startRename = () => {
    if (!project || small) return;
    setDraft(project.name);
    setEditingName(true);
  };

  const duplicate = async () => {
    if (!project || small) return;
    try {
      const { project: copy } = await api.create({
        name: `${project.name} copy`,
        description: project.description,
        mode: project.mode,
        design: project.design,
      });
      toast(`Duplicated as “${copy.name}”`);
      navigate(`/app/p/${copy.id}`);
    } catch (e: any) {
      toast(e?.message || 'Duplicate failed', 'error');
    }
  };

  // P5b: publish/unpublish to the public gallery (visibility column).
  const togglePublish = async () => {
    if (!project || small || publishing) return;
    setPublishing(true);
    try {
      const next = project.visibility === 'public' ? 'private' : 'public';
      const { project: saved } = await api.patch(project.id, { visibility: next });
      setProject(saved);
      if (saved.visibility === 'public') {
        toast('Published — now live on the gallery');
        const r = document.querySelector('.ws-proj-menu')?.getBoundingClientRect();
        if (r) void fireBurst(r.left + r.width / 2, r.top + r.height / 2);
      } else {
        toast('Unpublished — removed from the gallery');
      }
    } catch (e: any) {
      toast(e?.message || 'Publish failed', 'error');
    } finally {
      setPublishing(false);
    }
  };

  const comps = Array.isArray(shownDesign?.components) ? shownDesign!.components.length : 0;
  const nets = Array.isArray(shownDesign?.nets) ? shownDesign!.nets.length : 0;
  // The PCB tab needs the stage mounted once (its own fit-to-view runs on
  // entry); enable switching as soon as real design data exists.
  const allowSwitch = comps > 0 || nets > 0 || Boolean(project?.design?.pcb);

  // P6: Share — the public link for a published board, with copy + deep links.
  const shareUrl = project?.visibility === 'public'
    ? `${location.origin}/projects/${project.id}`
    : '';
  const copyShare = async () => {
    try {
      await navigator.clipboard.writeText(shareUrl);
      toast('Link copied — anyone with it can view and fork');
    } catch {
      toast('Copy blocked by the browser — copy the link from the gallery chip', 'error');
    }
  };

  let statusText = 'Ready';
  if (saveState === 'saving') statusText = 'Saving…';
  else if (saveState === 'saved') statusText = `Saved · rev ${project?.revision ?? '—'}`;
  else if (saveError) statusText = 'Save failed';

  // Grid columns: [dock, resizer, canvas, resizer, dock]; explicit placement
  // on each child so hidden pieces never shift the others.
  const hideDocks = small || frame.focus;
  const colL = hideDocks ? 0 : (frame.leftRail ? RAIL : frame.leftW);
  const colR = hideDocks ? 0 : (frame.rightRail ? RAIL : frame.rightW);
  const colT = hideDocks ? 0 : 5;
  const cols = `${colL}px ${colT}px minmax(0, 1fr) ${colT}px ${colR}px`;
  // §10.1: Inspector sits beside the panel at ≥1440px and a ≥400px dock.
  const split = !hideDocks && !frame.rightRail && frame.inspector
    && vw >= 1440 && frame.rightW >= 400;

  const projectItems = [
    { key: 'undo', label: 'Undo', hint: '⌘Z', disabled: small || !!preview || !histInfo.undo, onPick: () => timeTravel(-1) },
    { key: 'redo', label: 'Redo', hint: '⇧⌘Z', disabled: small || !!preview || !histInfo.redo, onPick: () => timeTravel(1) },
    { key: 'history', label: 'Version history…', hint: '§9.5', onPick: () => setShowHistory(true), disabled: small },
    { key: 'rules', label: 'Design rules…', hint: '§10.7', onPick: () => setShowRules(true), disabled: small },
    { key: 'bom', label: 'Bill of materials…', hint: '§10.12', onPick: () => setShowBom(true), disabled: small },
    { key: 'sim', label: 'Simulation…', hint: '§10.14', onPick: () => setShowSim(true), disabled: small },
    { key: 'export', label: 'Export…', hint: '§9.6', onPick: () => setShowExport(true), disabled: small || !!preview },
    { key: 'rename', label: 'Rename…', onPick: startRename, disabled: small, hint: small ? 'read-only' : 'F2' },
    { key: 'dup', label: 'Duplicate', onPick: () => { void duplicate(); }, disabled: small, hint: small ? 'read-only' : '' },
    { key: 'publish', label: project?.visibility === 'public' ? 'Unpublish from gallery' : 'Publish to gallery', hint: project?.visibility === 'public' ? 'live' : '', onPick: () => { void togglePublish(); }, disabled: small || publishing },
    { key: 'share', label: shareUrl ? 'Copy public link' : 'Publish to share', hint: shareUrl ? 'copies the board link' : 'share needs publish', disabled: !shareUrl, onPick: () => { void copyShare(); } },
    { key: 'settings', label: 'Settings…', onPick: () => setShowSettings(true) },
    { key: 'keys', label: 'Keyboard shortcuts…', hint: '?', onPick: () => setShowShortcuts(true) },
    { key: 'help', label: 'Help & docs', href: '/docs', hint: 'site' },
  ];

  return (
    <div className="shell">
      <header className="topbar">
        <div className="topbar-left">
          <button className="topbar-home" type="button" onClick={() => navigate('/app')} title="Back to your boards">
            <svg width="24" height="24" viewBox="0 0 100 100" aria-hidden="true">
              <rect x="4" y="4" width="92" height="92" rx="22" fill="var(--accent)" />
              <path d="M30 30 h40 l-26 40 h26" fill="none" stroke="var(--inverse-text)" strokeWidth="10" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
          <OverflowMenu
            label="Project menu"
            align="left"
            triggerClass="btn btn-ghost btn-xs ws-proj-menu"
            trigger={
              <span className="ws-proj-menu-inner">
                Project
                <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>
              </span>
            }
            items={projectItems}
          />
          <span className="chip c-chip-sm ws-crumbs" aria-hidden="true">boards /</span>
          {editingName ? (
            <input
              className="input ws-name-input"
              value={draft}
              autoFocus
              aria-label="Board name"
              onChange={(e) => setDraft(e.target.value)}
              onBlur={commitName}
              onKeyDown={(e) => {
                if (e.key === 'Enter') commitName();
                if (e.key === 'Escape') { setDraft(project?.name || ''); setEditingName(false); }
              }}
            />
          ) : (
            <button
              className="chip ws-name"
              type="button"
              onClick={startRename}
              disabled={small}
              title={small ? 'Read-only view' : 'Rename'}
            >
              {project?.name || '…'}
            </button>
          )}
          {project && <span className="chip c-chip-sm mono ws-chip-optional">{modeLabel(project.mode)}</span>}
          {project?.visibility === 'public' && (
            <a className="chip c-chip-sm ws-chip-optional" href="/projects" target="_blank" rel="noreferrer"
              title="Published on the gallery — open it">
              <span className="badge-dot" aria-hidden="true" />gallery
            </a>
          )}
        </div>
        <nav className="view-tabs" aria-label="Editor views">
          <button className={`view-tab${view === 'schematic' ? ' view-tab-active' : ''}`} type="button" aria-selected={view === 'schematic'} disabled={view !== 'schematic' && !allowSwitch} title={view !== 'schematic' && !allowSwitch ? 'Loading…' : undefined} onClick={() => setView('schematic')}>Schematic</button>
          <button className={`view-tab${view === 'bread' ? ' view-tab-active' : ''}`} type="button" aria-selected={view === 'bread'} disabled={!allowSwitch} title={!allowSwitch ? 'Loading…' : undefined} onClick={() => setView('bread')}>Breadboard</button>
          <button className={`view-tab${view === 'pcb' ? ' view-tab-active' : ''}`} type="button" aria-selected={view === 'pcb'} disabled={!allowSwitch} title={!allowSwitch ? 'Loading…' : undefined} onClick={() => setView('pcb')}>PCB</button>
          <button className={`view-tab${view === '3d' ? ' view-tab-active' : ''}`} type="button" aria-selected={view === '3d'} disabled={!allowSwitch} title={!allowSwitch ? 'Loading…' : undefined} onClick={() => setView('3d')}>3D</button>
          <button className={`view-tab${view === 'code' ? ' view-tab-active' : ''}`} type="button" aria-selected={view === 'code'} disabled={!allowSwitch} title={!allowSwitch ? 'Loading…' : undefined} onClick={() => setView('code')}>Code</button>
        </nav>
        <div className="topbar-right">
          {/* P10c §5.1: ▶ Run (copper) / ■ Stop + the sim clock (mono) */}
          <button type="button"
            className={`btn btn-sm ws-run-toggle ${simPhase === 'running' || simPhase === 'paused' ? 'btn-soft sim-stop-btn' : 'sim-run-btn'}`}
            onClick={() => (simPhase === 'running' || simPhase === 'paused' ? stopSim() : runSim())}
            title={simPhase === 'running' || simPhase === 'paused' ? 'Stop the simulation' : 'Start the simulation — solves the DC operating point of this board'}>
            {simPhase === 'running' || simPhase === 'paused' ? '■ Stop' : '▶ Run'}
          </button>
          {(simPhase === 'running' || simPhase === 'paused' || simPhase === 'stopped') && (
            <span className="chip c-chip-sm mono ws-sim-clock"
              title="Simulator time — elapsed since Start">
              {`${String(Math.floor(simMs / 60000)).padStart(2, '0')}:${String(Math.floor((simMs % 60000) / 1000)).padStart(2, '0')}`}
            </span>
          )}
          {/* §4.4 — virtual-time scheduling: the speed segmented + Pause/Step. */}
          {simPhase === 'running' && (
            <>
              <div className="seg ws-sim-speed" role="group" aria-label="Simulation speed">
                {SIM_SPEEDS.map((sp) => (
                  <button key={sp} type="button"
                    className="ws-sim-speed-btn"
                    aria-checked={simSpeed === sp}
                    title={`Run the simulation at ${sp}× real time`}
                    onClick={() => setSimSpeed(sp)}>
                    {`${sp}×`}
                  </button>
                ))}
              </div>
              <button type="button" className="btn btn-ghost btn-xs ws-sim-pause"
                title="Pause — the clock and the program hold; Step advances one tick"
                onClick={pauseSim}>
                Pause
              </button>
            </>
          )}
          {simPhase === 'paused' && (
            <>
              <span className="chip c-chip-sm ws-sim-live ws-sim-paused" title="The simulation is paused">
                <span className="badge-dot" aria-hidden="true" />Paused · {simSpeed}×
              </span>
              <button type="button" className="btn btn-soft btn-xs ws-sim-step"
                title="Advance exactly one 40 ms tick, then hold"
                onClick={stepSim}>
                Step
              </button>
              <button type="button" className="btn btn-primary btn-xs ws-sim-resume"
                title="Resume the simulation at the current speed"
                onClick={resumeSim}>
                Resume
              </button>
            </>
          )}
          {simPhase === 'running' && (
            <span className="chip c-chip-sm ws-sim-live" title={`The simulation is running · ${simSpeed}×`}>
              <span className="badge-dot" aria-hidden="true" />{`Running · ${simSpeed}×`}
            </span>
          )}
          <a className="chip c-chip-sm ws-tools-chip ws-chip-optional" href="/tools" target="_blank" rel="noopener"
            title="Bench calculators — trace width, divider, colour codes, LED, units, Ohm's wheel (opens in a new tab)">
            Tools ↗
          </a>
          <button type="button" className={`chip c-chip-sm ws-checks ws-chip-optional${checkCounts.error ? ' has-errors' : ''}`}
            title="Design checks — findings by severity"
            onClick={() => patchFrame({ panel: 'checks', rightRail: false })}>
            <span className="badge-dot" aria-hidden="true" />Checks <b>{checkCounts.total}</b>
          </button>
          <span className={`chip c-chip-sm ws-agent-chip ws-chip-optional${agentPrompt ? ' busy' : ''}`} title="The scripted agent plans, proposes and applies with your approval">
            {agentPrompt ? 'Agent · queued' : 'Agent idle'}
          </span>
          <span className="chip chip-save" aria-live="polite" role="status">{statusText}</span>
          <button
            className="btn btn-soft ws-share"
            type="button"
            disabled={!shareUrl}
            title={shareUrl ? 'Copy the public link — view and fork' : 'Publish to the gallery first, then share the public link'}
            onClick={() => { void copyShare(); }}
          >Share</button>
          <span className="chip c-chip-sm ws-presence ws-chip-optional" title="Present: you">
            <span className="ws-presence-face" aria-hidden="true">{(user?.username || user?.email || '?').slice(0, 1).toUpperCase()}</span>
            1
          </span>
          <OverflowMenu
            label="Account menu"
            triggerClass="dash-avatar"
            trigger={<span className="dash-avatar-face" aria-hidden="true">{(user?.username || user?.email || '?').slice(0, 2).toUpperCase()}</span>}
            items={[
              { key: 'boards', label: 'My boards', onPick: () => navigate('/app') },
              { key: 'site', label: 'Studio site', href: '/' },
              { key: 'out', label: 'Sign out', danger: true, onPick: () => { void signOut(); } },
            ]}
          />
        </div>
      </header>

      {/* P9a §9.5: revision preview banner — the whole workspace below reads
          the snapshot (shownDesign); edits are readOnly until exit. */}
      {preview && (
        <div className="ws-banner ws-banner-preview" role="status">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7z" /><circle cx="12" cy="12" r="3" /></svg>
          <span className="ws-banner-text">
            Viewing <b className="mono">revision {preview.rev}</b> — the board is read-only until you exit the preview.
          </span>
          <button type="button" className="btn btn-soft btn-xs ws-banner-exit" onClick={() => setPreview(null)}>Back to current</button>
        </div>
      )}
      {restoredBanner && (
        <div className="ws-banner ws-banner-restored" role="status">
          <span className="ws-banner-text">
            <b className="mono">r{restoredBanner.rev}</b> restored — the board is now
            <b className="mono"> revision {restoredBanner.now}</b>; the restore is itself a restore point in history.
          </span>
          <button type="button" className="btn btn-ghost btn-xs ws-banner-dismiss" aria-label="Dismiss restore notice" onClick={() => setRestoredBanner(null)}>Dismiss</button>
        </div>
      )}
      {/* P10c §5.3.1: the fault banner — non-modal, honest numbers, agent hand-off */}
      {(simPhase === 'running' || simPhase === 'paused') && simFaults.filter((f) => !simIgnored.includes(f.ref)).slice(0, 2).map((f) => (
        <div key={f.ref} className="ws-banner ws-banner-fault" role="alert">
          <span className="ws-banner-text">{f.text}</span>
          <button type="button" className="btn btn-soft btn-xs" onClick={() => { setAgentPrompt(f.prompt); patchFrame({ leftRail: false }); }}>Fix with agent</button>
          <button type="button" className="btn btn-ghost btn-xs" onClick={() => { setAgentPrompt(`Explain this fault: ${f.text}`); patchFrame({ leftRail: false }); }}>Explain</button>
          <button type="button" className="btn btn-ghost btn-xs" onClick={() => useSim.getState().ignoreFault(f.ref)}>Ignore once</button>
        </div>
      ))}

      <div className="workarea" style={{ gridTemplateColumns: cols }}>
        <aside className={`dock dock-left${frame.leftRail ? ' rail' : ''}`} aria-label="Agent dock" style={{ gridColumn: 1, display: hideDocks ? 'none' : undefined }}>
          {frame.leftRail ? (
            <>
              <button className="btn btn-ghost btn-icon rail-expand" type="button" aria-label="Expand agent dock" title="Expand agent dock"
                onClick={() => patchFrame({ leftRail: false })}>
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m9 6 6 6-6 6" /></svg>
              </button>
              <span className="rail-label">Agent</span>
            </>
          ) : (
            <>
              <div className="dock-head">
                <h2 className="dock-title">Agent</h2>
                <button className="btn btn-ghost btn-icon" type="button" aria-label="Collapse agent dock to rail" title="Collapse (drag the edge to resize)"
                  onClick={() => patchFrame({ leftRail: true })}>
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m15 6-6 6 6 6" /></svg>
                </button>
              </div>
              {project && (
                <Suspense fallback={<div className="ws-loading" aria-hidden="true"><div className="skeleton" style={{ width: 200, height: 16 }} /><div className="skeleton" style={{ width: 240, height: 64, marginTop: 12 }} /></div>}>
                  <AgentDock
                    projectId={project.id}
                    design={shownDesign}
                    readOnly={small || !!preview}
                    seedPrompt={agentPrompt}
                    onSeedConsumed={() => setAgentPrompt('')}
                    onApplyDesign={applyAgentDesign}
                  />
                </Suspense>
              )}
            </>
          )}
        </aside>

        {!hideDocks && (
          <Resizer
            side="left"
            slot={2}
            width={frame.leftW}
            min={LEFT.min}
            max={LEFT.max}
            onChange={(w) => setDockWidth('left', w)}
            onCommit={commitFrame}
            label="Resize agent dock"
          />
        )}

        <main
          ref={canvasRef}
          className={`canvas-area${frame.grid ? ' grid-on' : ''}`}
          aria-label="Board canvas"
          style={{ gridColumn: 3 }}
        >
          {small && state !== 'ok' && (
            <p className="ws-ro-banner" role="status">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                <circle cx="12" cy="12" r="9" /><path d="M12 8v5M12 16.5v.01" />
              </svg>
              Read-only view — editing wants a window of at least 1280&nbsp;×&nbsp;720. Resize to edit.
            </p>
          )}
          {state === 'loading' && (
            <div className="ws-loading" aria-hidden="true">
              <div className="skeleton" style={{ width: 220, height: 20 }} />
              <div className="skeleton" style={{ width: 320, height: 120, marginTop: 16 }} />
            </div>
          )}
          {state === 'missing' && (
            <div className="ws-message">
              <h1 className="ws-title">Project not found</h1>
              <p>It may have been deleted, or the link is off.</p>
              <button className="btn btn-primary" type="button" onClick={() => navigate('/app')}>Back to your boards</button>
            </div>
          )}
          {state === 'err' && (
            <div className="ws-message">
              <h1 className="ws-title">Couldn’t load this board</h1>
              <p>Something went sideways fetching it.</p>
              <button className="btn btn-primary" type="button" onClick={load}>Retry</button>
            </div>
          )}
          {state === 'denied' && (
            <div className="ws-message">
              <h1 className="ws-title">{deniedCopy(loadStatus).title}</h1>
              <p>{deniedCopy(loadStatus).body}</p>
              <div className="ws-msg-btns">
                <button className="btn btn-primary" type="button"
                  onClick={() => location.assign(`/login?next=${encodeURIComponent(location.pathname + location.search)}`)}>
                  Sign in
                </button>
                <button className="btn btn-ghost" type="button" onClick={() => navigate('/app')}>
                  Back to your boards
                </button>
              </div>
            </div>
          )}
          {state === 'offline' && (
            <div className="ws-message">
              <h1 className="ws-title">You’re offline</h1>
              <p>This board can’t reach the server — we’ll reload the moment you reconnect.</p>
              <button className="btn btn-primary" type="button" onClick={load}>Try again</button>
            </div>
          )}
          {state === 'ok' && project && (
            <>
              {view !== 'schematic' ? (
                <Suspense fallback={<div className="pcb-stage" aria-busy="true" />}>
                  {view === 'code' ? (
                    <CodeStage
                      design={shownDesign}
                      readOnly={small || !!preview}
                      onChange={applyDesign}
                      onLog={(m) => toast(m, 'ok')}
                    />
                  ) : view === 'bread' ? (
                    <BreadStage
                      design={shownDesign}
                      readOnly={small || !!preview}
                      running={simPhase === 'running' || simPhase === 'paused'}
                      simStates={simPhase === 'running' || simPhase === 'paused' ? simStates : undefined}
                      onToggleControl={toggleControl}
                      dirty={project.revision}
                    />
                  ) : view === 'pcb' ? (
                    <PcbStage
                      design={shownDesign}
                      readOnly={small || !!preview}
                      dirty={project.revision}
                      onChange={applyDesign}
                    />
                  ) : (
                    <ThreeView design={shownDesign} dirty={project.revision} />
                  )}
                </Suspense>
              ) : (
                <CanvasStage
                  projectId={project.id}
                  design={shownDesign}
                  snap={frame.snap}
                  readOnly={small || !!preview || simPhase === 'running' || simPhase === 'paused'}
                  running={simPhase === 'running' || simPhase === 'paused'}
                  paused={simPhase === 'paused'}
                  simStates={simPhase === 'running' || simPhase === 'paused' ? simStates : undefined}
                  simVolts={simPhase === 'running' || simPhase === 'paused' ? simVolts : undefined}
                  pinLevels={simPhase === 'running' || simPhase === 'paused' ? pinLevels : undefined}
                  onToggleControl={toggleControl}
                  hiddenLayers={hiddenLayers}
                  lockedLayers={lockedLayers}
                  activeLayer={stack.active}
                  onCoords={handleCoords}
                  onZoom={setZoomPct}
                  onPrompt={handlePrompt}
                  onChange={applyDesign}
                />
              )}
              <div className="ws-stats-float">
                <div className="ws-stats mono" aria-label="Board stats">
                  <span>{comps} part{comps === 1 ? '' : 's'}</span>
                  <span>{nets} net{nets === 1 ? '' : 's'}</span>
                  <span>rev {project.revision}</span>
                  <span>edited {relTime(project.updatedAt)}</span>
                </div>
              </div>
              {/* §5.4 — the Live controls tray: a card per controllable part
                  while Running (the pot's wiper slider). Dragging re-solves. */}
              <Suspense fallback={null}>
                <ControlCards
                  design={shownDesign}
                  refs={refdes}
                  simVolts={simVolts}
                  onSolve={solveNow}
                />
              </Suspense>
            </>
          )}
        </main>

        {!hideDocks && (
          <Resizer
            side="right"
            slot={4}
            width={frame.rightW}
            min={RIGHT.min}
            max={frame.panel === 'library' && !frame.rightRail ? LIB_MAX : RIGHT.max}
            onChange={(w) => setDockWidth('right', w)}
            onCommit={commitFrame}
            label="Resize panels dock"
          />
        )}

        <aside className={`dock dock-right${frame.rightRail ? ' rail' : ''}${split ? ' split' : ''}`} aria-label="Panels dock" style={{ gridColumn: 5, display: hideDocks ? 'none' : undefined }}>
          {frame.rightRail ? (
            <>
              <button className="btn btn-ghost btn-icon rail-expand" type="button" aria-label="Expand panels dock" title="Expand panels dock"
                onClick={() => patchFrame({ rightRail: false })}>
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m15 6-6 6 6 6" /></svg>
              </button>
              <span className="rail-label">Panels</span>
            </>
          ) : (
            <div className="dock-body">
              <div className="dock-head">
                <h2 className="dock-title">Panels</h2>
                <button className="btn btn-ghost btn-icon" type="button" aria-label="Collapse panels dock to rail" title="Collapse (drag the edge to resize)"
                  onClick={() => patchFrame({ rightRail: true })}>
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m9 6 6 6-6 6" /></svg>
                </button>
              </div>

              {/* §10.1: Library | Objects tablist; Inspector collapses (opens on selection). */}
              <div className={`panel-tabs${frame.rightW < TABS_ROOMY ? ' compact' : ''}`} role="tablist" aria-label="Panel"
                onKeyDown={(e) => {
                  if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
                    e.preventDefault();
                    const order: FramePrefs['panel'][] = ['library', 'objects', 'layers', 'checks', 'probe'];
                    const i = order.indexOf(frame.panel);
                    const next = order[(i + (e.key === 'ArrowRight' ? 1 : order.length - 1)) % order.length];
                    patchFrame({ panel: next });
                  }
                }}>
                <button type="button" role="tab" id="ptab-library" aria-controls="ppanel-library"
                  aria-selected={frame.panel === 'library'} tabIndex={frame.panel === 'library' ? 0 : -1}
                  className="panel-tab" title="Catalog — drag parts onto the canvas (⌘L)"
                  onClick={() => patchFrame({ panel: 'library' })}>Library</button>
                <button type="button" role="tab" id="ptab-objects" aria-controls="ppanel-objects"
                  aria-selected={frame.panel === 'objects'} tabIndex={frame.panel === 'objects' ? 0 : -1}
                  className="panel-tab" title="Everything on the board — click to select, F2 renames"
                  onClick={() => patchFrame({ panel: 'objects' })}>Objects</button>
                <button type="button" role="tab" id="ptab-layers" aria-controls="ppanel-layers"
                  aria-selected={frame.panel === 'layers'} tabIndex={frame.panel === 'layers' ? 0 : -1}
                  className="panel-tab" title="Stackup — layer presets, visibility, lock, active layer (§10.13)"
                  onClick={() => patchFrame({ panel: 'layers' })}>Layers</button>
                <button type="button" role="tab" id="ptab-checks" aria-controls="ppanel-checks"
                  aria-selected={frame.panel === 'checks'} tabIndex={frame.panel === 'checks' ? 0 : -1}
                  className={`panel-tab${checkCounts.error ? ' has-errors' : ''}`}
                  title="Design checks — ERC-style findings with Explain / Fix / Waive"
                  onClick={() => patchFrame({ panel: 'checks' })}>Checks{checkCounts.total > 0 ? ` · ${checkCounts.total}` : ''}</button>
                <button type="button" role="tab" id="ptab-probe" aria-controls="ppanel-probe"
                  aria-selected={frame.panel === 'probe'} tabIndex={frame.panel === 'probe' ? 0 : -1}
                  className={`panel-tab${probeLive && solving && probeDiverges ? ' has-errors' : ''}${probeLive ? ' is-live' : ''}`}
                  title="Probe — read the real board next to the simulation"
                  onClick={() => patchFrame({ panel: 'probe' })}>Probe{probeLive && solving && probeDiverges ? ` · ${probeDiverges}` : ''}</button>
                <button type="button" className="btn btn-ghost btn-icon panel-insp-toggle"
                  aria-label={frame.inspector ? 'Collapse Inspector' : 'Expand Inspector'}
                  aria-expanded={frame.inspector} aria-controls="ws-inspector"
                  title="Inspector — opens automatically when you select something"
                  onClick={() => patchFrame({ inspector: !frame.inspector })}>
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"
                    style={{ transform: frame.inspector ? 'rotate(180deg)' : 'none' }}><path d="m6 15 6-6 6 6" /></svg>
                </button>
              </div>

              <div className="dock-panels">
                <div className="dock-panel" role="tabpanel" id={`ppanel-${frame.panel}`} aria-labelledby={`ptab-${frame.panel}`} tabIndex={0}>
                  {frame.panel === 'library' ? (
                    <LibraryPanel design={shownDesign} sel={panelSel} readOnly={small || !!preview} onChange={applyDesign} />
                  ) : frame.panel === 'objects' ? (project ? (
                    <ObjectsTree design={shownDesign} sel={panelSel} readOnly={small || !!preview} onSelect={selectFromPanel} onChange={applyDesign} />
                  ) : (
                    <p className="dock-note">Loading board…</p>
                  )) : frame.panel === 'layers' && project ? (
                    <LayersPanel design={shownDesign} readOnly={small || !!preview} onChange={applyDesign} />
                  ) : frame.panel === 'checks' && project ? (
                    <ChecksPanel
                      design={shownDesign}
                      readOnly={small || !!preview}
                      rows={checksAll}
                      loading={checksLoading}
                      onRun={runChecks}
                      onExplain={(m) => { setAgentPrompt(m); patchFrame({ leftRail: false }); }}
                      onFix={(m) => { setAgentPrompt(m); patchFrame({ leftRail: false }); }}
                      waivers={waivers}
                      onWaive={onWaive}
                      onUnwaive={onUnwaive}
                    />
                  ) : frame.panel === 'probe' && project ? (
                    <ProbePanel design={project.design} name={project.name} solving={solving}
                      readOnly={small || !!preview} onChange={applyDesign} refdes={refdes}
                      onControl={(partId, control, value) => { useSim.getState().setControl(partId, control, value); solveNow(); }} />
                  ) : (
                    <p className="dock-note">Loading board…</p>
                  )}
                </div>
                <div className="insp-wrap" hidden={!frame.inspector}>
                  {project && (
                    <Inspector design={shownDesign} sel={panelSel} project={project}
                      readOnly={small || !!preview} refdes={refdes} onChange={applyDesign} onSelect={selectFromPanel}
                      onEditRules={() => setShowRules(true)}
                      onOpenSim={() => setShowSim(true)} />
                  )}
                </div>
              </div>

              {project && (
                <div className="ws-dock-notes">
                  <label className="field ws-notes">
                    <span className="field-label">Design notes</span>
                    <textarea
                      className="textarea"
                      rows={4}
                      value={notes}
                      disabled={small}
                      placeholder="Constraints, fab target, that thing you must not forget…"
                      onChange={(e) => setNotes(e.target.value)}
                    />
                  </label>
                  <div className="ws-notes-actions">
                    <button
                      className="btn btn-primary"
                      type="button"
                      disabled={small || saveState === 'saving' || notes === (project.description || '')}
                      onClick={async () => { const ok = await save({ description: notes }, 'Could not save notes'); if (ok) toast('Notes saved'); }}
                    >
                      {saveState === 'saving' ? 'Saving…' : 'Save notes'}
                    </button>
                    {notes !== (project.description || '') && (
                      <span className="mono ws-dirty">unsaved changes</span>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}
        </aside>
      </div>

      <footer className="statusbar">
        <span className="mono ws-coords" aria-label="Cursor position">{coords}</span>
        <button type="button" className="chip" aria-pressed={frame.grid} title="Dot grid on the canvas"
          onClick={() => patchFrame({ grid: !frame.grid })}>Grid</button>
        <button type="button" className="chip" aria-pressed={frame.snap} title="Snaps parts and wires to the grid (green guides line parts up)"
          onClick={() => patchFrame({ snap: !frame.snap })}>Snap</button>
        <span className="chip ws-opt" title="Units toggle lands with the PCB view (P7)">mm</span>
        <button type="button" className="chip ws-opt ws-layer-chip"
          title={`Active layer: ${stack.layers.find((l) => l.id === stack.active)?.name || stack.active} — click to manage the stackup`}
          aria-label={`Active layer ${stack.active} — open the Layers panel`}
          onClick={() => patchFrame({ panel: 'layers', rightRail: false })}>{stack.active}</button>
        <span className="chip ws-opt">Schematic</span>
        <span className="chip ws-opt" title="Zoom — scroll to zoom at the cursor, 0 fits, 1 is 100%">{zoomPct}%</span>
        <span className="spacer" />
        {frame.focus && (
          <button type="button" className="chip ws-focus-pill" onClick={() => patchFrame({ focus: false })}
            title="Exit focus mode">
            Focus mode · ⌘\ to exit
          </button>
        )}
        <button type="button" className={`chip ws-opt${drcText.includes('err') ? ' drc-err' : drcText.includes('warn') ? ' drc-warn' : ''}`} title="Design checks — open the Checks panel"
          aria-label={`Design check status: ${drcText}`}
          onClick={() => patchFrame({ panel: 'checks', rightRail: false })}>{drcText}</button>
        {degraded.on && (
          <span className="chip ws-opt ws-degraded" title="Large board — stage transitions are off so panning stays smooth">
            {degraded.text}
          </span>
        )}
        <span className="ws-conn" title="Live connection">
          <span className={`ws-conn-dot${online ? '' : ' off'}`} aria-hidden="true" />
          <span className="mono">{online ? 'online' : 'offline'}</span>
        </span>
        <span className="chip ws-opt" title="Collaborators land with sharing (P6)">1 online</span>
      </footer>

      {showRules && project && (
        <Dialog title="Design rules" onClose={() => setShowRules(false)} size="l">
          <Suspense fallback={<p className="dock-note">Loading rules…</p>}>
            <RulesDialog
              design={shownDesign}
              readOnly={small || !!preview}
              onChange={applyDesign}
              onSaved={() => { setShowRules(false); toast('Rules saved'); }}
              onCancel={() => setShowRules(false)}
            />
          </Suspense>
        </Dialog>
      )}

      {showBom && project && (
        <Dialog title="Bill of materials" onClose={() => setShowBom(false)} size="l">
          <Suspense fallback={<p className="dock-note">Loading BOM…</p>}>
            <BomDialog
              design={shownDesign}
              refs={refdes}
              name={project.name}
              readOnly={small || !!preview}
              onFix={(m) => {
                // Same hand-off as Checks → Fix: queue the prompt and open the dock.
                setAgentPrompt(m);
                patchFrame({ leftRail: false });
                setShowBom(false);
              }}
            />
          </Suspense>
        </Dialog>
      )}

      {showSim && project && (
        <Dialog title="Simulation" onClose={() => setShowSim(false)} size="l">
          <Suspense fallback={<p className="dock-note">Loading simulation…</p>}>
            <SimDialog
              design={shownDesign}
              refs={refdes}
              name={project.name}
              readOnly={small || !!preview}
              onChange={applyDesign}
              onSaved={() => { setShowSim(false); toast('Simulation setup saved'); }}
              onCancel={() => setShowSim(false)}
              onFix={(m) => {
                // Same hand-off as Checks → Fix and the BOM dialog: queue + open the dock.
                setAgentPrompt(m);
                patchFrame({ leftRail: false });
                setShowSim(false);
              }}
            />
          </Suspense>
        </Dialog>
      )}

      {showHistory && project && (
        <Dialog title="Version history" onClose={() => setShowHistory(false)} size="l">
          <Suspense fallback={<p className="dock-note">Loading revision history…</p>}>
            <HistoryDialog
              project={project}
              readOnly={small}
              onPreview={(rev, d) => { setPreview({ rev, design: d }); setShowHistory(false); }}
              onRestore={restoreRev}
            />
          </Suspense>
        </Dialog>
      )}

      {showExport && project && (
        <Dialog title="Export" onClose={() => setShowExport(false)} size="l">
          <Suspense fallback={<p className="dock-note">Preparing exports…</p>}>
            <ExportDialog
              design={project.design}
              refs={refdes}
              name={project.name}
              revision={project.revision}
            />
          </Suspense>
        </Dialog>
      )}

      {showSettings && (
        <Dialog title="Settings" onClose={() => setShowSettings(false)} size="m">
          <SettingsDialog frame={frame} onFrame={patchFrame} />
        </Dialog>
      )}

      {showShortcuts && (
        <Dialog title="Keyboard shortcuts" onClose={() => setShowShortcuts(false)} size="m">
          <div className="shortcuts-grid">
            <span className="mono">⌘\</span><span>Focus mode — canvas only</span>
            <span className="mono">⌘Z / ⇧⌘Z</span><span>Undo / redo canvas edits (Ctrl on Windows)</span>
            <span className="mono">⌘K</span><span>Search your boards (dashboard)</span>
            <span className="mono">Enter</span><span>Save the inline rename</span>
            <span className="mono">Esc</span><span>Cancel rename / close dialogs</span>
            <span className="mono">← →</span><span>Nudge the dock edge you’re on (Shift = big step)</span>
            <span className="mono">?</span><span>This list</span>
            <span className="mono">V H W P C M T</span><span>Tools — Select, Pan, Wire, Place, Comment, Measure, Text (Esc → Select)</span>
            <span className="mono">H-drag / Space+drag</span><span>Pan the canvas — middle-drag or two fingers work too</span>
            <span className="mono">Scroll</span><span>Zoom at the cursor (⌘± steps); pinch on touch</span>
            <span className="mono">0 / 1</span><span>Fit the board / real size 1:1</span>
            <span className="mono">Del</span><span>Delete the selection — arrows nudge (⇧ = big step)</span>
            <span className="mono">F2 / Del</span><span>Objects panel — rename / delete the active row (H hides, L locks)</span>
            <span className="mono">⌘L</span><span>Open Library and focus its search</span>
            <span className="mono">Checks tab</span><span>ERC-style findings — click one to focus the part; Explain / Fix with the agent / Waive with a reason</span>
            <span className="mono">Agent dock</span><span>Prompt → plan card (steer with ↑, Stop anytime) → approve the diff → applied</span>
          </div>
        </Dialog>
      )}
    </div>
  );
}
