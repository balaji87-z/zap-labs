// Design rules dialog (spec §10.7, P7d): fabricator templates + global
// minimums, selector rules with live match counts, !important, precedence
// reordering (later rows win over earlier ones) and the superseded value
// each row strikes through. Edits buffer locally and save as ONE undoable
// design write; invalid selectors block the save with an inline syntax hint.
import { useState } from 'react';
import type { Design } from '../canvas/model';
import {
  FAB_TEMPLATES, SEL_PLACEHOLDER, SEL_SYNTAX, effectiveBefore, fmtMm, matchCount,
  minClearanceMm, minDrillMm, minTraceMm, parseSelector, rulesOf,
} from '../canvas/rules';
import type { RuleProp, RuleRow } from '../canvas/rules';

interface LocalRow { id: string; sel: string; prop: RuleProp; mm: string; important: boolean }

let uid = 0;
const rowId = () => `rule-${Date.now().toString(36)}${(uid++).toString(36)}`;
const mmOk = (s: string) => { const n = parseFloat(s); return Number.isFinite(n) && n > 0; };

const MOVE_UP = <path d="M18 15l-6-6-6 6" />;
const MOVE_DOWN = <path d="M6 9l6 6 6-6" />;
const TRASH = <><path d="M3 6h18" /><path d="M8 6V4h8v2" /><path d="M19 6l-1 14H6L5 6" /></>;

export default function RulesDialog({ design, readOnly, onChange, onSaved, onCancel }: {
  design: Design;
  readOnly: boolean;
  onChange: (next: Design) => void;
  onSaved?: () => void;
  onCancel?: () => void;
}) {
  const base = rulesOf(design);
  const [fab, setFab] = useState(base.fab || 'Custom');
  const [g, setG] = useState({
    trace: String(minTraceMm(base)),
    clr: String(minClearanceMm(base)),
    drill: String(minDrillMm(base)),
  });
  const [rows, setRows] = useState<LocalRow[]>(() => (base.rules || []).map((r) => ({
    id: r.id || rowId(), sel: r.sel, prop: r.prop, mm: String(r.mm), important: !!r.important,
  })));
  const [rowErr, setRowErr] = useState<Record<string, string>>({});
  const [err, setErr] = useState('');

  const parsed = rows.map((r) => parseSelector(r.sel));
  const chainRows: RuleRow[] = rows.map((r) => ({
    id: r.id, sel: r.sel, prop: r.prop, mm: parseFloat(r.mm), important: r.important,
  }));
  // The floor the dialog previews against is the LOCAL one — template edits
  // aren't saved yet, so the superseded value must come from this draft.
  const localMeta = {
    fab,
    minTraceMm: parseFloat(g.trace),
    minClearanceMm: parseFloat(g.clr),
    minDrillMm: parseFloat(g.drill),
  };

  const applyTemplate = (t: typeof FAB_TEMPLATES[number]) => {
    if (readOnly) return;
    setG({ trace: String(t.minTraceMm), clr: String(t.minClearanceMm), drill: String(t.minDrillMm) });
    setFab(t.label);
    setErr('');
  };
  const setRow = (i: number, patch: Partial<LocalRow>) =>
    setRows((rs) => rs.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const moveRow = (i: number, dir: -1 | 1) =>
    setRows((rs) => {
      const j = i + dir;
      if (j < 0 || j >= rs.length) return rs;
      const next = [...rs];
      [next[i], next[j]] = [next[j], next[i]];
      return next;
    });
  const addRow = () =>
    setRows((rs) => [...rs, { id: rowId(), sel: '', prop: 'width', mm: '', important: false }]);

  const save = () => {
    if (readOnly) return;
    const errors: Record<string, string> = {};
    rows.forEach((r) => {
      if (!parseSelector(r.sel)) errors[r.id] = `Use ${SEL_SYNTAX}`;
      else if (!mmOk(r.mm)) errors[r.id] = 'Value must be a positive number of millimetres';
    });
    setRowErr(errors);
    if (Object.keys(errors).length) { setErr('Fix the highlighted rows before saving.'); return; }
    if (!mmOk(g.trace) || !mmOk(g.clr) || !mmOk(g.drill)) {
      setErr('Global minimums must be positive numbers of millimetres.');
      return;
    }
    setErr('');
    const saved: RuleRow[] = rows.map((r) => ({
      id: r.id, sel: r.sel.trim(), prop: r.prop, mm: parseFloat(r.mm), ...(r.important ? { important: true } : {}),
    }));
    onChange({
      ...design,
      meta: {
        ...(design.meta || {}),
        rules: {
          fab: fab || 'Custom',
          ...(base.layers !== undefined ? { layers: base.layers } : {}),
          minTraceMm: parseFloat(g.trace),
          minClearanceMm: parseFloat(g.clr),
          minDrillMm: parseFloat(g.drill),
          rules: saved,
        },
      },
    });
    onSaved?.();
  };

  return (
    <div className="rules-panel">
      <section className="rules-sec" aria-labelledby="rules-fab-h">
        <div className="rules-sec-head">
          <h3 id="rules-fab-h" className="rules-h">Fabricator setup</h3>
          <span className="rules-custom mono" title="Current setup">{fab}</span>
        </div>
        <div className="rules-templates" role="group" aria-label="Fabricator templates">
          {FAB_TEMPLATES.map((t) => (
            <button key={t.id} type="button" className="chip" aria-pressed={fab === t.label}
              disabled={readOnly} title={`Standard-service minimums for ${t.label}`}
              onClick={() => applyTemplate(t)}>{t.label}</button>
          ))}
        </div>
        <div className="rules-globals">
          <label className="field">
            <span className="field-label">Min track (mm)</span>
            <input className="input mono" inputMode="decimal" value={g.trace} disabled={readOnly}
              aria-label="Minimum track width in millimetres"
              onChange={(e) => { setG({ ...g, trace: e.target.value }); setFab('Custom'); setErr(''); }} />
          </label>
          <label className="field">
            <span className="field-label">Min clearance (mm)</span>
            <input className="input mono" inputMode="decimal" value={g.clr} disabled={readOnly}
              aria-label="Minimum clearance in millimetres"
              onChange={(e) => { setG({ ...g, clr: e.target.value }); setFab('Custom'); setErr(''); }} />
          </label>
          <label className="field">
            <span className="field-label">Min drill (mm)</span>
            <input className="input mono" inputMode="decimal" value={g.drill} disabled={readOnly}
              aria-label="Minimum drill in millimetres"
              onChange={(e) => { setG({ ...g, drill: e.target.value }); setFab('Custom'); setErr(''); }} />
          </label>
        </div>
      </section>

      <section className="rules-sec" aria-labelledby="rules-sel-h">
        <div className="rules-sec-head">
          <h3 id="rules-sel-h" className="rules-h">Selector rules</h3>
          <button type="button" className="btn btn-soft btn-sm" disabled={readOnly} onClick={addRow}>Add rule</button>
        </div>

        {rows.length === 0 && (
          <p className="dock-note">No selector rules yet — the global minimum applies to every object.</p>
        )}

        {rows.map((r, i) => {
          const p = parsed[i];
          const before = effectiveBefore(localMeta, chainRows, i, r.prop);
          return (
            <div key={r.id} className={`rules-row${p ? '' : ' invalid'}`}>
              <div className="rules-row-main">
                <input
                  className="input rules-sel mono" value={r.sel} disabled={readOnly}
                  aria-label={`Selector ${i + 1}`} placeholder={SEL_PLACEHOLDER} spellCheck={false}
                  title={SEL_SYNTAX}
                  onChange={(e) => { setRow(i, { sel: e.target.value }); setRowErr({ ...rowErr, [r.id]: '' }); setErr(''); }}
                />
                <select className="input rules-prop" value={r.prop} disabled={readOnly}
                  aria-label={`Property ${i + 1}`}
                  onChange={(e) => setRow(i, { prop: e.target.value as RuleProp })}>
                  <option value="width">width</option>
                  <option value="clearance">clearance</option>
                </select>
                <input
                  className="input rules-mm mono" value={r.mm} disabled={readOnly} inputMode="decimal"
                  aria-label={`Value in millimetres for rule ${i + 1}`} placeholder="0.2"
                  onChange={(e) => { setRow(i, { mm: e.target.value }); setRowErr({ ...rowErr, [r.id]: '' }); setErr(''); }}
                />
                <span className="rules-mm-unit mono" aria-hidden="true">mm</span>
                <button type="button" className="chip rules-imp" aria-pressed={!!r.important} disabled={readOnly}
                  title="!important — this rule outranks the object's own value too"
                  aria-label={`Rule ${i + 1} important`}
                  onClick={() => setRow(i, { important: !r.important })}>!</button>
                <span className="rules-prev mono" title="Value this rule supersedes at its position">
                  <span className="chain-step beaten">{fmtMm(before)}</span>
                  <span className="chain-arrow" aria-hidden="true">→</span>
                  <span className="chain-step active">{r.mm || '—'}</span>
                </span>
                <span className="rules-match mono" title="Objects this selector matches right now">
                  {p ? `${matchCount(design, p)} match${matchCount(design, p) === 1 ? '' : 'es'}` : '—'}
                </span>
                <span className="rules-move">
                  <button type="button" className="btn btn-ghost btn-icon" disabled={readOnly || i === 0}
                    aria-label={`Move rule ${i + 1} up (earlier rules lose)`} title="Move up — earlier rows lose the cascade"
                    onClick={() => moveRow(i, -1)}>
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{MOVE_UP}</svg>
                  </button>
                  <button type="button" className="btn btn-ghost btn-icon" disabled={readOnly || i === rows.length - 1}
                    aria-label={`Move rule ${i + 1} down (later rules win)`} title="Move down — later rows win the cascade"
                    onClick={() => moveRow(i, 1)}>
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{MOVE_DOWN}</svg>
                  </button>
                  <button type="button" className="btn btn-ghost btn-icon" disabled={readOnly}
                    aria-label={`Delete rule ${i + 1}`} title="Delete rule"
                    onClick={() => setRows((rs) => rs.filter((_, j) => j !== i))}>
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{TRASH}</svg>
                  </button>
                </span>
              </div>
              {rowErr[r.id] && <p className="rules-err" role="alert">{rowErr[r.id]}</p>}
            </div>
          );
        })}
      </section>

      <p className="rules-cascade dock-note">
        <strong>Cascade:</strong> global minimum → matching rows (later rows win) → the object's own
        value; <strong>!important</strong> outranks the object too. Widths are millimetres; the
        superseded value is shown struck through on each row.
      </p>

      {err && <p className="rules-err" role="alert">{err}</p>}

      <div className="rules-foot">
        <span className="dock-note">Saves as one undoable change (⌘Z).</span>
        <span className="rules-foot-btns">
          <button type="button" className="btn btn-ghost btn-sm" onClick={onCancel}>Cancel</button>
          <button type="button" className="btn btn-soft btn-sm" disabled={readOnly} onClick={save}>Save rules</button>
        </span>
      </div>
    </div>
  );
}
