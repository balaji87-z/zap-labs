// Agent dock (P4d · §10.10): threads, bubbles, live plan card (reorder/lock),
// stop/steer mid-run, check-in cards, approval diff, tool-call chips, working
// line with expandable context, citations, knowledge "Remember this?" prompts,
// error + Retry. The agent itself is the deterministic scripted engine in
// agent.ts backed by the server stub — no live LLM in P4d.
//
// Run-loop state lives in a ref (mutable RunState) and is snapshotted into
// React state per beat — the same StrictMode-safe pattern the frame prefs use
// (updaters stay pure, no side effects inside setState).
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api';
import { ApiError } from '../api';
import type { Design } from '../canvas/model';
import { newId } from '../canvas/model';
import {
  makeRunState, runStep, stepTools, steerTo, mergeProposal,
} from '../agent';
import type { RunState, Proposal, ToolCall } from '../agent';

// A remembered fact (browser-local; the real store ships with accounts).
interface Knowledge { id: string; text: string }

export interface Thread {
  id: string;
  title: string;
  bubbles: Array<{ id: string; role: 'user' | 'agent'; text: string; ts: number }>;
  run: RunState | null;
  diff: { tools: ToolCall[]; design: Design } | null;
  approved?: boolean;
  rejected?: boolean;
  error?: string;
  lastPrompt?: string;   // for Retry
}

interface Props {
  projectId: string;
  design: Design;
  readOnly: boolean;
  seedPrompt: string;          // context-menu / Checks handoff (P4b/P4d)
  onSeedConsumed: () => void;
  onApplyDesign: (d: Design) => void;   // Workspace: save + refresh checks
}

const STEP_ICON: Record<string, string> = { analyze: '◌', fetch: '⌕', edit: '✎', verify: '✓' };

export default function AgentDock({ projectId, design, readOnly, seedPrompt, onSeedConsumed, onApplyDesign }: Props) {
  const [threads, setThreads] = useState<Thread[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [composer, setComposer] = useState('');
  const [showThreads, setShowThreads] = useState(false);
  const [working, setWorking] = useState(false);
  const [knowledge, setKnowledge] = useState<Knowledge[]>([]);
  const [askRemember, setAskRemember] = useState<string | null>(null);
  const [attach, setAttach] = useState(false);
  const [showContext, setShowContext] = useState(false);
  // @mentions: typing @ offers the board's parts/nets; picking inserts the name.
  const [mention, setMention] = useState<string | null>(null);
  const mentionItems = useMemo(() => {
    const parts = (design.components || []).map((c) => c.name).filter(Boolean);
    const nets = (design.nets || []).map((n) => n.name).filter(Boolean);
    const q = (mention || '').toLowerCase();
    return [...parts, ...nets].filter((nm) => nm.toLowerCase().includes(q)).slice(0, 6);
  }, [design, mention]);
  const scroller = useRef<HTMLDivElement>(null);
  const timers = useRef<number[]>([]);
  const runRef = useRef<Map<string, RunState>>(new Map());   // threadId → live state
  const designRef = useRef<Design>(design);
  useEffect(() => { designRef.current = design; }, [design]);
  useEffect(() => () => { timers.current.forEach((t) => window.clearTimeout(t)); }, []);
  useEffect(() => {
    scroller.current?.scrollTo({ top: scroller.current.scrollHeight });
  }, [threads, working]);

  const active = threads.find((t) => t.id === activeId) || null;

  // Context-menu / Checks prompt handoff opens (or reuses) a thread.
  const submitRef = useRef<(t: string) => void>(() => {});
  useEffect(() => {
    if (!seedPrompt) return;
    submitRef.current(seedPrompt);
    onSeedConsumed();
  }, [seedPrompt, onSeedConsumed]);

  const snapshotThread = useCallback((tid: string, st: RunState) => {
    const snap: RunState = { ...st, lines: [...st.lines], tools: [...st.tools], plan: st.plan.map((s) => ({ ...s })), checkIns: st.checkIns.map((c) => ({ ...c })) };
    setThreads((ts) => ts.map((t) => (t.id === tid ? { ...t, run: snap } : t)));
  }, []);

  // ── the run loop (one beat per step, deterministic delays) ──────────────
  const finishPlan = useCallback((tid: string) => {
    const st = runRef.current.get(tid);
    if (!st) return;
    const hasEdits = (st.proposal?.components?.length || 0) + (st.proposal?.connections?.length || 0) > 0;
    if (hasEdits) {
      st.phase = 'awaiting-approval';
      const merged = mergeProposal(designRef.current, st.proposal!);
      setThreads((ts) => ts.map((t) => (t.id === tid ? {
        ...t,
        run: { ...st, lines: [...st.lines], tools: [...st.tools], plan: st.plan.map((s) => ({ ...s })), checkIns: st.checkIns.map((c) => ({ ...c })) },
        diff: { tools: merged.tools, design: merged.design },
      } : t)));
    } else {
      st.phase = 'done';
      snapshotThread(tid, st);
    }
    setWorking(false);
  }, [snapshotThread]);

  const tick = useCallback((tid: string) => {
    const st = runRef.current.get(tid);
    if (!st || st.phase !== 'running') return;
    const cont = runStep(st, designRef.current);
    const tools = stepTools(st, designRef.current);
    st.tools.push(...tools);
    snapshotThread(tid, st);
    if (!cont) {
      const h = window.setTimeout(() => finishPlan(tid), 60);
      timers.current.push(h);
      return;
    }
    // A check-in pauses the loop until answered (answerCheckIn resumes).
    const open = st.checkIns.some((c) => !c.answer);
    if (open) { setWorking(false); return; }
    const h = window.setTimeout(() => tick(tid), 340);
    timers.current.push(h);
  }, [snapshotThread, finishPlan]);

  const answerCheckIn = useCallback((tid: string, ciId: string, key: string) => {
    const st = runRef.current.get(tid);
    if (!st) return;
    const ci = st.checkIns.find((c) => c.id === ciId);
    if (ci) ci.answer = key;
    st.lines.push({ kind: 'tool', text: key === 'continue' ? 'Continuing the plan.' : 'Staging — the diff below is the whole change.' });
    snapshotThread(tid, st);
    setWorking(true);
    const h = window.setTimeout(() => tick(tid), 260);
    timers.current.push(h);
  }, [snapshotThread, tick]);

  const stop = useCallback((tid: string) => {
    timers.current.forEach((t) => window.clearTimeout(t));
    timers.current = [];
    const st = runRef.current.get(tid);
    if (st) { st.phase = 'stopped'; snapshotThread(tid, st); }
    setWorking(false);
  }, [snapshotThread]);

  // ── submit a prompt ─────────────────────────────────────────────────────
  const submit = useCallback(async (text: string) => {
    const prompt = text.trim();
    if (!prompt || readOnly) return;
    setComposer('');
    setWorking(true);
    const tid = newId('thr');
    setThreads((ts) => [
      ...ts,
      {
        id: tid,
        title: prompt.length > 42 ? `${prompt.slice(0, 42)}…` : prompt,
        bubbles: [{ id: newId('bub'), role: 'user', text: prompt, ts: Date.now() }],
        run: null,
        diff: null,
        lastPrompt: prompt,
      },
    ]);
    setActiveId(tid);
    // Knowledge prompt heuristic: a stable preference-shaped sentence.
    if (/always|prefer|remember|never use|from now on/i.test(prompt)) setAskRemember(prompt);
    try {
      const { proposal: row } = await api.propose(projectId, prompt);
      const proposal = row.change_set as Proposal;
      (proposal as any).__changeId = row.id;   // Apply marks the row applied
      // The agent's prose reply lands as a bubble; warnings as transcript lines.
      setThreads((ts) => ts.map((t) => (t.id === tid ? {
        ...t,
        bubbles: [...t.bubbles, { id: newId('bub'), role: 'agent', text: proposal.summary || 'Working out a plan…', ts: Date.now() }],
      } : t)));
      const st = makeRunState(tid, prompt, proposal);
      (proposal.warnings || []).forEach((w) => st.lines.push({ kind: 'warn', text: w }));
      runRef.current.set(tid, st);
      snapshotThread(tid, st);
      const h = window.setTimeout(() => tick(tid), 360);
      timers.current.push(h);
    } catch (e: any) {
      runRef.current.delete(tid);
      const msg = e instanceof ApiError && e.message ? e.message : 'The agent could not be reached.';
      setThreads((ts) => ts.map((t) => (t.id === tid ? { ...t, error: msg } : t)));
      setWorking(false);
    }
  }, [readOnly, projectId, tick, snapshotThread]);
  submitRef.current = submit;

  // ── approval ────────────────────────────────────────────────────────────
  const approve = useCallback(async (tid: string) => {
    const t = threads.find((x) => x.id === tid);
    if (!t?.diff) return;
    onApplyDesign(t.diff.design);            // Workspace saves + refreshes checks
    const st = runRef.current.get(tid);
    if (st) st.phase = 'done';
    setThreads((ts) => ts.map((x) => (x.id === tid ? { ...x, approved: true, run: x.run ? { ...x.run, phase: 'done' } : null } : x)));
    setWorking(false);
    const changeId = (t.run?.proposal as any)?.__changeId;
    if (changeId) {
      try { await api.applyChange(projectId, changeId); } catch { /* row stays pending — harmless */ }
    }
  }, [threads, onApplyDesign, projectId]);

  const reject = useCallback((tid: string) => {
    const st = runRef.current.get(tid);
    if (st) st.phase = 'done';
    setThreads((ts) => ts.map((x) => (x.id === tid ? { ...x, rejected: true, run: x.run ? { ...x.run, phase: 'done' } : null } : x)));
    setWorking(false);
  }, []);

  const retry = useCallback((tid: string) => {
    const t = threads.find((x) => x.id === tid);
    if (t?.lastPrompt) submit(t.lastPrompt);
  }, [threads, submit]);

  // ── derived UI bits ─────────────────────────────────────────────────────
  const newThread = () => {
    const tid = newId('thr');
    setThreads((ts) => [...ts, { id: tid, title: 'New thread', bubbles: [], run: null, diff: null }]);
    setActiveId(tid);
  };

  const keyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      setMention(null);
      submit(composer);
    }
  };

  const composerChange = (v: string) => {
    setComposer(v);
    const m = /@([A-Za-z0-9_-]*)$/.exec(v);
    setMention(m ? m[1] : null);
  };

  const pickMention = (name: string) => {
    composerChange(composer.replace(/@([A-Za-z0-9_-]*)$/, `@${name} `));
    setMention(null);
  };

  return (
    <div className="agentdock" data-testid="agent-dock">
      <div className="agentdock-bar">
        <button type="button" className="btn btn-ghost agentdock-threads-btn" aria-expanded={showThreads}
          onClick={() => setShowThreads((v) => !v)}>
          Threads{threads.length ? ` · ${threads.length}` : ''}
        </button>
        <button type="button" className="btn btn-ghost btn-icon" title="New thread" aria-label="New thread" onClick={newThread}>+</button>
      </div>

      {showThreads && (
        <ul className="agentdock-threadlist" role="listbox" aria-label="Agent threads">
          {threads.map((t) => (
            <li key={t.id}>
              <button type="button" role="option" aria-selected={t.id === activeId}
                className={`agentdock-thread${t.id === activeId ? ' on' : ''}`}
                onClick={() => setActiveId(t.id)}>
                {t.title}
              </button>
            </li>
          ))}
          {!threads.length && <li className="agentdock-thread-empty">No threads yet — ask below.</li>}
        </ul>
      )}

      <div className="agentdock-thread-view">
        {!active && (
          <div className="agentdock-empty">
            <p className="dock-note">
              Ask for parts, wiring, reviews or explanations — the agent proposes,
              you approve. Try&nbsp;
              <button type="button" className="linklike" onClick={() => submit('Add an LED')}>“Add an LED”</button>.
            </p>
          </div>
        )}

        {active && (
          <div className="agentdock-scroll" ref={scroller} aria-live="polite" aria-label="Agent conversation">
            {active.bubbles.map((b) => (
              <div key={b.id} className={`agent-bubble ${b.role}`}>{b.text}</div>
            ))}

            {/* Working line */}
            {working && active.run?.phase === 'running' && (
              <p className="agent-working" role="status">Working<span className="agent-working-dots" aria-hidden="true" /></p>
            )}

            {/* Transcript */}
            {active.run?.lines.map((l, i) => (
              <div key={i} className={`agent-line agent-line-${l.kind}`}>
                {l.kind === 'step' && <span className="agent-line-marker" aria-hidden="true">›</span>}
                <span>{l.text}</span>
                {l.detail && <span className="agent-line-detail">{l.detail}</span>}
              </div>
            ))}

            {/* Tool-call chips */}
            {!!active.run?.tools.length && (
              <div className="agent-tools" aria-label="Tool calls">
                {active.run.tools.slice(-8).map((tc, i) => (
                  <span key={i} className={`agent-tool agent-tool-${tc.kind}`} title={tc.detail || tc.label}>
                    {tc.kind === 'read-design' ? 'READ' : tc.kind === 'catalog' ? 'CAT' : tc.kind === 'place' ? 'PLACE' : tc.kind === 'wire' ? 'WIRE' : 'CHECK'}
                    <b>{tc.label}</b>
                  </span>
                ))}
              </div>
            )}

            {/* Live plan card (§10.10) */}
            {!!active.run?.plan.length && active.run.phase !== 'done' && (
              <div className="agent-plan" aria-label="Agent plan">
                <div className="agent-plan-head">
                  <span>Plan</span>
                  <span className="agent-plan-count">{Math.min(active.run.stepIdx, active.run.plan.length)}/{active.run.plan.length}</span>
                </div>
                <ol>
                  {active.run.plan.map((s, i) => {
                    const done = i < active.run!.stepIdx;
                    const current = i === active.run!.stepIdx;
                    const locked = i < active.run!.stepIdx;   // done steps can't move
                    return (
                      <li key={s.id} className={`${done ? 'done' : ''}${current ? ' current' : ''}`} data-step={s.id}>
                        <span className="agent-plan-icon" aria-hidden="true">{STEP_ICON[s.kind] || '·'}</span>
                        <span className="agent-plan-title">{s.title}</span>
                        {s.detail && <span className="agent-plan-detail">{s.detail}</span>}
                        {!locked && i > 0 && (
                          <span className="agent-plan-acts">
                            <button type="button" title="Run this next" aria-label={`Run “${s.title}” next`}
                              onClick={() => {
                                const st = runRef.current.get(active.id);
                                if (!st) return;
                                steerTo(st, s.id);
                                snapshotThread(active.id, st);
                              }}>↑</button>
                          </span>
                        )}
                      </li>
                    );
                  })}
                </ol>
                {active.run.phase === 'running' && (
                  <div className="agent-plan-foot">
                    <button type="button" className="btn btn-soft btn-sm" onClick={() => stop(active.id)}>Stop</button>
                    <span className="agent-plan-hint">↑ runs a step next</span>
                  </div>
                )}
              </div>
            )}

            {/* Check-in card (only while the run is actually live) */}
            {active.run?.phase === 'running' && active.run.checkIns.filter((c) => !c.answer).map((ci) => (
              <div key={ci.id} className="agent-checkin" role="group" aria-label={ci.question}>
                <p>{ci.question}</p>
                <div>
                  {ci.options.map((o) => (
                    <button key={o.key} type="button" className="btn btn-soft btn-sm"
                      onClick={() => answerCheckIn(active.id, ci.id, o.key)}>{o.label}</button>
                  ))}
                </div>
              </div>
            ))}

            {/* Citations */}
            {active.run && active.run.phase !== 'running' && !!active.run.proposal?.citations?.length && (
              <div className="agent-cites">
                {active.run.proposal.citations.map((c, i) => (
                  <span key={i} className="agent-cite" title={`${c.kind} citation`}>⌕ {c.label}</span>
                ))}
              </div>
            )}

            {/* Unresolved questions */}
            {!!active.run?.proposal?.unresolved_questions?.length && active.run.phase !== 'running' && (
              <div className="agent-questions">
                {active.run.proposal.unresolved_questions.map((q, i) => <p key={i}>{q}</p>)}
              </div>
            )}

            {/* Approval diff */}
            {active.diff && !active.approved && !active.rejected && (
              <div className="agent-diff" aria-label="Proposed changes">
                <p className="agent-diff-title">Proposed changes</p>
                <ul>
                  {active.diff.tools.filter((t) => t.kind === 'place' || t.kind === 'wire').map((t, i) => (
                    <li key={i}><code>{t.kind === 'place' ? '+' : '~'}</code> {t.label}{t.detail ? ` — ${t.detail}` : ''}</li>
                  ))}
                </ul>
                <div className="agent-diff-acts">
                  <button type="button" className="btn btn-primary btn-sm" onClick={() => approve(active.id)}>Apply</button>
                  <button type="button" className="btn btn-ghost btn-sm" onClick={() => reject(active.id)}>Discard</button>
                </div>
              </div>
            )}
            {active.approved && <p className="agent-status agent-status-ok" role="status">Applied to the board ✓</p>}
            {active.rejected && <p className="agent-status" role="status">Proposal discarded.</p>}

            {/* Error + Retry */}
            {active.error && (
              <div className="agent-error" role="alert">
                <p>{active.error}</p>
                <button type="button" className="btn btn-soft btn-sm" onClick={() => retry(active.id)}>Retry</button>
              </div>
            )}
          </div>
        )}

        {/* Knowledge prompt */}
          {askRemember && (
            <div className="agent-remember" role="alertdialog" aria-label="Remember this?">
              <p>Remember this for later threads?</p>
              <p className="agent-remember-fact">“{askRemember}”</p>
              <div>
                <button type="button" className="btn btn-soft btn-sm" onClick={() => {
                  setKnowledge((k) => [...k, { id: newId('kn'), text: askRemember }]);
                  setAskRemember(null);
                }}>Remember</button>
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => setAskRemember(null)}>Ignore</button>
              </div>
            </div>
          )}
          {knowledge.length > 0 && (
            <p className="agent-knowledge" title={knowledge.map((k) => k.text).join('\n')}>
              ✦ {knowledge.length} remembered fact{knowledge.length === 1 ? '' : 's'}
            </p>
          )}

          {/* Composer */}
          <div className="agentdock-composer">
            <div className="agentdock-mode" role="group" aria-label="Agent mode">
              <button type="button" className="on" aria-pressed="true">Agent</button>
              <button type="button" aria-pressed="false" disabled title="Chat-only mode ships with the live agent">Chat</button>
            </div>
            <textarea
              className="agentdock-input"
              rows={2}
              placeholder={readOnly ? 'Read-only view — the agent edits nothing here' : 'Describe a change — @ mentions a part, ⌘↩ to send…'}
              value={composer}
              disabled={readOnly}
              onChange={(e) => composerChange(e.target.value)}
              onKeyDown={keyDown}
              aria-label="Message the agent"
            />
            {mention !== null && mentionItems.length > 0 && (
              <ul className="agentdock-mentions" role="listbox" aria-label="Mention a part or net">
                {mentionItems.map((nm) => (
                  <li key={nm}>
                    <button type="button" role="option" onClick={() => pickMention(nm)}>{nm}</button>
                  </li>
                ))}
              </ul>
            )}
            <div className="agentdock-composer-acts">
              <button type="button" className="btn btn-ghost btn-icon" title="Attach board context" aria-label="Attach board context" aria-pressed={attach}
                onClick={() => { setAttach((v) => !v); setShowContext(true); }}>📎</button>
              <button type="button" className="btn btn-ghost btn-icon" title="Voice input ships with the live agent" aria-label="Voice input (coming soon)" disabled>🎙</button>
              <span className="agentdock-model" title="Model picker lands with the live agent">scripted · v0</span>
              <button type="button" className="btn btn-primary btn-sm" disabled={readOnly || !composer.trim()}
                onClick={() => submit(composer)}>Send</button>
            </div>
            {attach && showContext && (
              <div className="agent-context" role="note">
                <button type="button" className="linklike" aria-expanded={showContext}
                  onClick={() => setShowContext((v) => !v)}>
                  Attached: current design ({design.components?.length || 0} parts, {design.nets?.length || 0} nets)
                </button>
                {showContext && (
                  <pre>{JSON.stringify({ components: (design.components || []).map((c) => c.name), nets: (design.nets || []).map((n) => n.name) }, null, 1)}</pre>
                )}
              </div>
            )}
          </div>
      </div>
    </div>
  );
}
