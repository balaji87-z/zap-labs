// P4d agent core (§10.10) — proposal types, the design-merge engine and the
// deterministic run loop the Agent dock drives. No React here.
//
// The server's scripted stub (server/hardware-ai.js) returns proposals whose
// components/connections are *declarative* — names, not ids — because the
// ids don't exist until we merge. The merge engine:
//   • allocates real ids for new components (newId, skipped names kept),
//   • resolves connections by { componentId } (existing part) or { name }
//     (newly added part), and by { net } (existing net) vs { name } on the
//     to- side creating a net named after the *from* endpoint when absent,
//   • lifts `disconnections` off their nets first, so a part can be inserted
//     in series (the pin moves from its old net onto the new part),
//   • never drops unknown fields, so extended Inspector fields survive.
// Same prompt + same design → same resulting design (pinned by harness).

import { newId } from './canvas/model.ts';
import type { Design, CComp, CNet } from './canvas/model.ts';

// ── proposal shapes (mirror of server/hardware-ai.js) ───────────────────────

export interface PlanStep {
  id: string;
  title: string;
  kind: 'analyze' | 'fetch' | 'edit' | 'verify';
  detail?: string;
}

export interface Proposal {
  project_requirements: Record<string, any>;
  components: Array<{ type: string; name: string; value?: string; [k: string]: any }>;
  connections: Array<{
    from: { componentId?: string; name?: string; pinId?: string };
    to: { componentId?: string; name?: string; pinId?: string; net?: string };
  }>;
  /** Pins to lift off a named net before the connections are made. Without a
   *  pinId, every connection the part has on that net is lifted. */
  disconnections?: Array<{ componentId?: string; name?: string; pinId?: string; net: string }>;
  power_domains: any[];
  firmware_targets: any[];
  simulation_scenarios: any[];
  pcb_constraints: any[];
  assumptions: string[];
  warnings: string[];
  unresolved_questions: string[];
  summary?: string;
  plan?: PlanStep[];
  citations?: Array<{ kind: string; label: string }>;
  notes?: string[];
}

// A single tool call the agent "ran" during a run (chips in the transcript).
export interface ToolCall {
  kind: 'read-design' | 'catalog' | 'place' | 'wire' | 'unwire' | 'validate';
  label: string;
  detail?: string;
}

// A check-in card: mid-run question the agent pauses on (§10.10).
export interface CheckIn {
  id: string;
  question: string;
  options: Array<{ key: string; label: string }>;
  answer?: string;
}

// The result of one agent run.
export interface RunResult {
  proposal: Proposal;
  design: Design | null;        // merged design (null = nothing to apply)
  tools: ToolCall[];
  checkIns: CheckIn[];
}

// ── the merge engine ────────────────────────────────────────────────────────

/** Merge a proposal's components/connections into the design. Deterministic. */
export function mergeProposal(design: Design, proposal: Proposal): { design: Design; tools: ToolCall[] } {
  const base: Design = {
    components: Array.isArray(design.components) ? design.components.map((c) => ({ ...c })) : [],
    nets: Array.isArray(design.nets) ? design.nets.map((n) => ({ ...n, connections: [...(n.connections || [])] })) : [],
    wires: Array.isArray(design.wires) ? design.wires.map((w) => ({ ...w })) : [],
    comments: Array.isArray(design.comments) ? design.comments.map((c) => ({ ...c })) : [],
    texts: Array.isArray(design.texts) ? design.texts.map((t) => ({ ...t })) : [],
    meta: design.meta ? { ...design.meta } : {},
  };
  const comps = base.components as CComp[];
  const nets = base.nets as CNet[];
  const tools: ToolCall[] = [];

  // Layout for new parts: cascade below the current content, left→right rows
  // of 4. Deterministic from the current comp count.
  const place = (n: number) => {
    const maxY = comps.reduce((m, c) => Math.max(m, (c.y || 0) + 100), 0);
    const row = Math.floor(n / 4);
    const col = n % 4;
    return { x: 40 + col * 220, y: maxY + 60 + row * 160 };
  };

  // 1. Components: keep requested refdes if free, else suffix -2, -3…
  const nameTaken = (nm: string) => comps.some((c) => c.name.toLowerCase() === nm.toLowerCase());
  const idByName = new Map<string, string>();
  proposal.components.forEach((pc, i) => {
    let name = String(pc.name || `${pc.type}-${i + 1}`);
    if (nameTaken(name)) {
      let n = 2;
      while (nameTaken(`${name}-${n}`)) n += 1;
      name = `${name}-${n}`;
    }
    const { x, y } = place(comps.length);
    const comp: CComp = { id: newId('comp'), type: pc.type, name, x, y };
    // Copy known display fields; unknown keys pass through untouched.
    for (const [k, v] of Object.entries(pc)) {
      if (k === 'type' || k === 'name') continue;
      (comp as any)[k] = v;
    }
    comps.push(comp);
    idByName.set(name.toLowerCase(), comp.id);
    tools.push({ kind: 'place', label: `place ${name}`, detail: pc.value || pc.type });
  });

  // 2. Connections: resolve endpoints, then group into nets.
  //    from: {componentId|name, pinId} — 'name' resolves against the new parts
  //    (or an existing part as fallback). to: same, or {net} = existing net.
  const netKey = (nm: string) => nm.toLowerCase();
  const existing = (ref: { componentId?: string; name?: string }): string | null => {
    if (ref.componentId && comps.some((c) => c.id === ref.componentId)) return ref.componentId;
    if (ref.name) {
      const byNew = idByName.get(ref.name.toLowerCase());
      if (byNew) return byNew;
      const byOld = comps.find((c) => c.name.toLowerCase() === ref.name!.toLowerCase());
      if (byOld) return byOld.id;
    }
    return null;
  };

  // Group declared connections by target net: {net} names an existing net;
  // otherwise the *from* component's name names a new net (agent convention:
  // wiring U1:GPIO2 → R1 creates net "U1"… but the stub always pairs with
  // {net} or two new-part hops, so derive: name = from-part refdes + '/' +
  // pin when no explicit net, keeping it stable + readable).
  // Lift first: a pin being moved must be off its old net before the new
  // connections land, or the part would end up bridging both.
  (proposal.disconnections || []).forEach((dc) => {
    const compId = existing(dc);
    const net = nets.find((n) => n.name.toLowerCase() === netKey(String(dc.net || '')));
    if (!compId || !net) return;
    const kept = net.connections.filter((c) => !(c.componentId === compId && (!dc.pinId || c.pinId === dc.pinId)));
    if (kept.length === net.connections.length) return;   // nothing to lift
    net.connections = kept;
    const comp = comps.find((c) => c.id === compId)!;
    tools.push({ kind: 'unwire', label: `${comp.name}${dc.pinId ? `:${dc.pinId}` : ''} off ${net.name}` });
  });
  // A net the lift emptied is gone, not left behind as a dangling name.
  for (let i = nets.length - 1; i >= 0; i--) if (!nets[i].connections.length) nets.splice(i, 1);

  const pending: Array<{ fromId: string; fromPin?: string; toId?: string; toPin?: string; netName: string }> = [];
  proposal.connections.forEach((conn) => {
    const fromId = existing(conn.from || {});
    if (!fromId) return; // unresolvable — skipped, never half-wired
    const fromComp = comps.find((c) => c.id === fromId)!;
    let netName: string;
    if (conn.to && conn.to.net) {
      netName = conn.to.net;
    } else {
      const toId = existing(conn.to || {});
      const toComp = toId ? comps.find((c) => c.id === toId)! : null;
      // Two resolved endpoints → chain net named "A-to-B"; one endpoint on an
      // explicit new-part name → net named after the from part.
      netName = toComp ? `${fromComp.name}-to-${toComp.name}` : fromComp.name;
    }
    const toId = conn.to ? existing(conn.to) : undefined;
    pending.push({
      fromId,
      fromPin: conn.from?.pinId,
      toId: toId || undefined,
      toPin: conn.to?.pinId,
      netName,
    });
    tools.push({ kind: 'wire', label: netName, detail: conn.from?.pinId ? `${fromComp.name}:${conn.from.pinId}` : fromComp.name });
  });

  pending.forEach((p) => {
    let net = nets.find((n) => n.name.toLowerCase() === netKey(p.netName));
    if (!net) {
      net = { id: newId('net'), name: p.netName, connections: [] };
      nets.push(net);
      tools.push({ kind: 'wire', label: `net ${p.netName}` });
    }
    if (!net.connections.some((c) => c.componentId === p.fromId && (!c.pinId || !p.fromPin || c.pinId === p.fromPin))) {
      net.connections.push({ componentId: p.fromId, ...(p.fromPin ? { pinId: p.fromPin } : {}) });
    }
    if (p.toId && !net.connections.some((c) => c.componentId === p.toId && (!c.pinId || !p.toPin || c.pinId === p.toPin))) {
      net.connections.push({ componentId: p.toId, ...(p.toPin ? { pinId: p.toPin } : {}) });
    }
  });

  return { design: base, tools };
}

/** Does the proposal change the board at all (vs. an analysis-only answer)? */
export function proposalHasEdits(p: Proposal | null | undefined): boolean {
  return (p?.components?.length || 0) + (p?.connections?.length || 0) + (p?.disconnections?.length || 0) > 0;
}

// ── the run loop ────────────────────────────────────────────────────────────
// The scripted agent "runs" its plan with beats: each plan step resolves to a
// transcript line after a short, deterministic delay; edits beat-check on the
// verify step. The dock drives it via tick(); stop() aborts between beats and
// steer() reorders the remaining plan (locked steps stay first).

export interface RunState {
  threadId: string;
  prompt: string;
  proposal: Proposal | null;
  plan: PlanStep[];             // live order (steer reorders; locks pinned)
  stepIdx: number;              // next step to run
  lines: RunLine[];             // transcript
  phase: 'planning' | 'running' | 'awaiting-approval' | 'done' | 'stopped' | 'error';
  tools: ToolCall[];
  checkIns: CheckIn[];
  error?: string;
}

export interface RunLine {
  kind: 'step' | 'tool' | 'note' | 'warn' | 'question' | 'checkin';
  text: string;
  detail?: string;
}

export function makeRunState(threadId: string, prompt: string, proposal: Proposal): RunState {
  return {
    threadId,
    prompt,
    proposal,
    plan: (proposal.plan || []).map((s) => ({ ...s })),
    stepIdx: 0,
    lines: [],
    phase: 'running',
    tools: [],
    checkIns: [],
  };
}

/** Run ONE plan step, mutating st. Returns true when the run continues. */
export function runStep(st: RunState, _design: Design): boolean {
  const step = st.plan[st.stepIdx];
  if (!step) return false;
  st.lines.push({ kind: 'step', text: step.title, detail: step.detail });

  // After the first edit step (and only for edit proposals): the one scripted
  // check-in (§10.10) — the loop pauses here until the dock answers it.
  const hasEdits = proposalHasEdits(st.proposal);
  if (step.kind === 'edit' && hasEdits && !st.checkIns.length) {
    st.checkIns.push({
      id: `ci-${st.threadId}`,
      question: 'Before I finish: apply the changes now, or keep them staged for review?',
      options: [
        { key: 'continue', label: 'Apply and finish' },
        { key: 'stage', label: 'Stage for review' },
      ],
    });
    st.lines.push({ kind: 'checkin', text: 'Paused for your call — apply now or stage for review?' });
    st.stepIdx += 1;
    return true;
  }

  st.stepIdx += 1;
  return st.stepIdx < st.plan.length;
}

/** The beat after each step: run the tool-call the step implies. */
export function stepTools(st: RunState, design: Design): ToolCall[] {
  const step = st.plan[st.stepIdx - 1];
  if (!step) return [];
  switch (step.kind) {
    case 'analyze':
      return [{ kind: 'read-design', label: 'read design', detail: step.detail }];
    case 'fetch':
      return [{ kind: 'catalog', label: 'catalog lookup', detail: step.detail }];
    case 'edit': {
      // The merge runs once per run (first edit beat); later edit steps are
      // the same staged change — no duplicate tool chips.
      if (st.tools.some((t) => t.kind === 'place' || t.kind === 'wire' || t.kind === 'unwire')) return [];
      const merged = mergeProposal(design, st.proposal!);
      return merged.tools;
    }
    default:
      return [{ kind: 'validate', label: 'run checks' }];
  }
}

// ── steer + undo bookkeeping ────────────────────────────────────────────────

/** Reorder the remaining plan: the named step runs next. Locked steps never move. */
export function steerTo(st: RunState, stepId: string) {
  const i = st.plan.findIndex((s) => s.id === stepId);
  if (i <= st.stepIdx) return;                    // already done or locked zone
  const [s] = st.plan.splice(i, 1);
  st.plan.splice(st.stepIdx, 0, s);               // next up
  st.lines.push({ kind: 'tool', text: `Steered — “${s.title}” runs next` });
}

export function lockStep(st: RunState, stepId: string) {
  const s = st.plan.find((x) => x.id === stepId);
  if (s) st.lines.push({ kind: 'tool', text: `Locked “${s.title}”` });
}
