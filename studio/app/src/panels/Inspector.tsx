// Inspector (spec §10.6): header with object type + name + quick actions
// (lock, duplicate, delete), collapsible Properties / Sourcing / Simulation /
// Layout rules / Documents sections, per-type field tables, "Mixed" values
// across a multi-selection that edit every object at once, and "=" expression
// fields (result line below, inline error, "Outputs multiple values" when the
// field spans objects). With nothing selected it shows project-level info:
// name, description, board properties and a global rules summary.
import { useMemo, useState } from 'react';
import type { KeyboardEvent as RKeyboardEvent, ReactNode } from 'react';
import { bboxOf, listComments, listComps, listNets, listTexts, listWires, stackOf, UNIT } from '../canvas/model';
import { fmtMm, minClearanceMm, minDrillMm, minTraceMm, rulesOf, widthChain } from '../canvas/rules';
import type { ChainStep } from '../canvas/rules';
import { searchUrl } from '../canvas/bom';
import type { Design } from '../canvas/model';
import type { Project } from '../api';
import { modeLabel } from '../util';
import { deleteObjects, duplicateComps } from './ops';
import { evalExpr, fmtNum } from './expr';

const TYPES = ['generic', 'resistor', 'capacitor', 'inductor', 'led', 'diode', 'transistor', 'ic', 'module', 'connector', 'sensor', 'supply'];
const LAYERS = ['top', 'bottom', 'silk'];

interface FieldDef {
  key: string;
  label: string;
  type?: 'select' | 'num';
  options?: string[];
  scale?: number;      // display = raw / scale, stored = value × scale (mm fields)
}

const PART_FIELDS: FieldDef[] = [
  { key: 'value', label: 'Value' },
  { key: 'footprint', label: 'Footprint' },
  { key: 'partNumber', label: 'Part number' },
  { key: 'manufacturer', label: 'Manufacturer' },
  { key: 'tolerance', label: 'Tolerance' },
  { key: 'rating', label: 'Rating' },
  { key: 'model3d', label: '3D model' },
  { key: 'x', label: 'X (mm)', type: 'num', scale: UNIT },
  { key: 'y', label: 'Y (mm)', type: 'num', scale: UNIT },
  { key: 'rotation', label: 'Rotation', type: 'num' },
];
const NET_FIELDS: FieldDef[] = [
  { key: 'netClass', label: 'Class' },
  { key: 'width', label: 'Width' },
  { key: 'impedance', label: 'Impedance target' },
  { key: 'color', label: 'Colour' },
];
const TRACE_FIELDS: FieldDef[] = [
  { key: 'net', label: 'Net' },
  { key: 'layer', label: 'Layer', type: 'select', options: LAYERS },
  { key: 'width', label: 'Width' },
  { key: 'curve', label: 'Curve radius' },
];
const TEXT_FIELDS: FieldDef[] = [
  { key: 'text', label: 'Content' },
  { key: 'size', label: 'Font size', type: 'num' },
  { key: 'layer', label: 'Layer', type: 'select', options: LAYERS },
  { key: 'rotation', label: 'Rotation', type: 'num' },
];

// ── One key/value row: text/select + "=" expression support ───────────────
function InsField(props: {
  label: string;
  value: string;            // display string
  mixed: boolean;           // multi-selection with differing values
  multi: boolean;           // more than one object selected
  disabled: boolean;
  type?: 'select' | 'text';
  options?: string[];
  onCommit: (v: string) => void;
}) {
  const [buf, setBuf] = useState<string | null>(null);
  const shown = buf ?? (props.mixed ? '' : props.value);
  const isExpr = props.type !== 'select' && shown.startsWith('=');
  const live = isExpr ? evalExpr(shown) : null;

  const commit = () => {
    if (buf === null) return;
    const next = buf;
    setBuf(null);
    if (isExpr) {
      if (live?.ok) props.onCommit(fmtNum(live.value));
      return;   // invalid expression: the inline error showed while typing, revert
    }
    if (next !== '' || !props.mixed) props.onCommit(next);
  };

  const keyCommit = (e: RKeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') { e.preventDefault(); commit(); }
    else if (e.key === 'Escape') { e.stopPropagation(); setBuf(null); }
  };

  const title = props.disabled ? 'Editing wants a window of at least 1280 × 720' : undefined;

  return (
    <label className="insp-field">
      <span className="insp-key">{props.label}</span>
      <span className="insp-val">
        {props.type === 'select' ? (
          <select
            className="select insp-input"
            value={shown}
            disabled={props.disabled}
            title={title}
            onChange={(e) => { setBuf(null); props.onCommit(e.target.value); }}
          >
            {props.mixed && <option value="" disabled>Mixed</option>}
            {props.options?.map((o) => <option key={o} value={o}>{o}</option>)}
          </select>
        ) : (
          <input
            className="input insp-input mono"
            value={shown}
            placeholder={props.mixed ? 'Mixed' : undefined}
            disabled={props.disabled}
            title={title}
            spellCheck={false}
            onChange={(e) => setBuf(e.target.value)}
            onBlur={commit}
            onKeyDown={keyCommit}
          />
        )}
        {isExpr && live && (
          <span className={`insp-expr mono${live.ok ? '' : ' insp-err'}`} role="status">
            {live.ok
              ? `= ${fmtNum(live.value)}${props.multi ? ' · Outputs multiple values' : ''}`
              : 'Invalid expression'}
          </span>
        )}
      </span>
    </label>
  );
}

function Section({ id, title, open, onToggle, children }: {
  id: string; title: string; open: boolean; onToggle: () => void; children: ReactNode;
}) {
  return (
    <div className={`insp-sec${open ? ' open' : ''}`} data-sec={id}>
      <button
        type="button"
        className="insp-sec-head"
        aria-expanded={open}
        aria-controls={`insp-sec-${id}`}
        onClick={onToggle}
      >
        <svg className="insp-chev" width="12" height="12" viewBox="0 0 24 24" fill="none"
          stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="m9 6 6 6-6 6" />
        </svg>
        {title}
      </button>
      {open && <div className="insp-sec-body" id={`insp-sec-${id}`}>{children}</div>}
    </div>
  );
}

interface Props {
  design: Design | undefined;
  sel: string[];
  project: Project | null;
  readOnly: boolean;
  refdes: Map<string, string>;
  onChange: (next: Design) => void;
  onSelect: (ids: string[]) => void;   // move the selection (Duplicate → copies)
  onEditRules: () => void;             // open the Design rules dialog (P7d §10.7)
  onOpenSim: () => void;               // open the Simulation dialog (P7f §10.14)
}

export default function Inspector({ design, sel, project, readOnly, refdes, onChange, onSelect, onEditRules, onOpenSim }: Props) {
  const [openSecs, setOpenSecs] = useState<Record<string, boolean>>({
    properties: true, sourcing: false, simulation: false, rules: false, documents: false,
  });
  const toggleSec = (k: string) => setOpenSecs((s) => ({ ...s, [k]: !s[k] }));

  const selSet = useMemo(() => new Set(sel), [sel]);
  const comps = useMemo(() => listComps(design).filter((c) => selSet.has(c.id)), [design, selSet]);
  const nets = useMemo(() => listNets(design).filter((n) => selSet.has(n.id)), [design, selSet]);
  const wires = useMemo(() => listWires(design).filter((w) => selSet.has(w.id)), [design, selSet]);
  const texts = useMemo(() => listTexts(design).filter((t) => selSet.has(t.id)), [design, selSet]);
  // P7d §10.7 — live rules summary + the selected object's width cascade
  // (superseded values render struck through in the section below).
  const rMeta = rulesOf(design);
  const chain: ChainStep[] | null = useMemo(() => {
    if (!design) return null;
    if (wires.length) {
      const net = wires[0].net ? listNets(design).find((n) => n.name === wires[0].net) : undefined;
      return widthChain(design, {
        ownWidth: wires[0].width, ownWidthLabel: 'trace',
        netName: net?.name ?? wires[0].net, netClass: net?.netClass,
      });
    }
    if (nets.length) {
      return widthChain(design, {
        ownWidth: nets[0].width, ownWidthLabel: 'net',
        netName: nets[0].name, netClass: nets[0].netClass,
      });
    }
    return null;
  }, [design, wires, nets]);
  const comments = useMemo(() => listComments(design).filter((c) => selSet.has(c.id)), [design, selSet]);

  const allComps = useMemo(() => listComps(design), [design]);
  const allNets = useMemo(() => listNets(design), [design]);
  const allWires = useMemo(() => listWires(design), [design]);
  const allTexts = useMemo(() => listTexts(design), [design]);
  const allComments = useMemo(() => listComments(design), [design]);

  const counts = [comps.length, nets.length, wires.length, texts.length + comments.length].filter((n) => n > 0).length;
  const kind: 'part' | 'net' | 'trace' | 'text' | 'none' =
    counts === 0 ? 'none'
      : counts > 1 ? 'none'                      // mixed-kind selection: no per-type fields
        : comps.length ? 'part'
          : nets.length ? 'net'
            : wires.length ? 'trace' : 'text';
  const objects: any[] = kind === 'part' ? comps : kind === 'net' ? nets : kind === 'trace' ? wires
    : kind === 'text' ? [...texts, ...comments] : [];
  const selCount = sel.length;
  const multi = selCount > 1;

  // Patch the selected objects — every list is mapped so mixed-kind
  // selections (parts + a net, say) patch each object in its own array.
  const applyTo = (fn: (o: any) => any) => {
    const hit = (o: { id: string }) => selSet.has(o.id);
    onChange({
      ...design,
      components: allComps.map((o) => (hit(o) ? fn(o) : o)),
      nets: allNets.map((o) => (hit(o) ? fn(o) : o)),
      wires: allWires.map((o) => (hit(o) ? fn(o) : o)),
      texts: allTexts.map((o) => (hit(o) ? fn(o) : o)),
      comments: allComments.map((o) => (hit(o) ? fn(o) : o)),
    });
  };

  const valueOf = (key: string): string => {
    const raw = objects[0]?.[key];
    if (raw === undefined || raw === null || raw === '') return '';
    if (typeof raw === 'number') return fmtNum(raw);
    return String(raw);
  };
  const mixed = (key: string): boolean => {
    if (!multi || objects.length < 2) return false;
    const first = String(objects[0]?.[key] ?? '');
    return objects.some((o) => String(o[key] ?? '') !== first);
  };
  const displayOf = (def: FieldDef): string => {
    if (def.scale) {
      const raw = objects[0]?.[def.key];
      if (raw === undefined || raw === null || raw === '') return '';
      return fmtNum(Number(raw) / def.scale);
    }
    if (def.key === 'text' && objects[0]) return String(objects[0].text ?? '');
    return valueOf(def.key);
  };
  const commitText = (key: string) => (v: string) => applyTo((o) => ({ ...o, [key]: v }));
  const commitNum = (def: FieldDef) => (v: string) => {
    const n = parseFloat(v);
    if (Number.isNaN(n)) return;
    const scale = def.scale ?? 1;
    applyTo((o) => ({ ...o, [def.key]: n * scale }));
  };

  // Layer options follow the live stackup (P7c): a 4-layer board offers the
  // inner rows, the 2-layer default stays top/bottom/silk.
  const layerOpts = useMemo(() => stackOf(design).layers.map((l) => l.id), [design]);
  const renderField = (def: FieldDef) => (
    <InsField
      key={def.key}
      label={def.label}
      value={displayOf(def)}
      mixed={mixed(def.key)}
      multi={multi}
      disabled={readOnly}
      type={def.type === 'select' ? 'select' : 'text'}
      options={def.key === 'layer' ? layerOpts : def.options}
      onCommit={def.type === 'num' ? commitNum(def) : commitText(def.key)}
    />
  );

  // ── Quick actions ───────────────────────────────────────────────────────
  const allLocked = comps.length > 0 && comps.every((c) => c.locked);
  const toggleLock = () => applyTo((o) => ({ ...o, locked: !allLocked }));
  const doDuplicate = () => {
    if (readOnly || !design || !comps.length) return;
    const r = duplicateComps(design, comps.map((c) => c.id));
    if (r.ids.length) { onChange(r.design); onSelect(r.ids); }   // select the copies
  };
  const doDelete = () => {
    if (readOnly || !design || !selCount) return;
    onChange(deleteObjects(design, sel));
    onSelect([]);
  };

  const kindLabel = counts === 0 ? 'BOARD' : counts > 1 ? 'SELECTION'
    : kind === 'part' ? 'PART' : kind === 'net' ? 'NET' : kind === 'trace' ? 'TRACE' : 'TEXT';
  const nameText = counts === 0
    ? (project?.name || 'Untitled board')
    : multi
      ? `${selCount} objects selected`
      : kind === 'part'
        ? `${refdes.get(comps[0]?.id) || comps[0]?.name} · ${comps[0]?.name}`
        : kind === 'net' ? nets[0]?.name
          : kind === 'trace' ? `Trace · ${Math.max(1, Math.round((wires[0]?.points.length || 2) / 2))} pts`
            : String(objects[0]?.text || 'Text');

  // ── Project-level (nothing selected) ────────────────────────────────────
  const bb = useMemo(() => bboxOf(design), [design]);
  const sim = ((design as any)?.meta?.simulation || {}) as { analysis?: string; temp?: string };
  const commitSim = (key: string) => (v: string) => {
    onChange({
      ...design,
      meta: { ...((design as any)?.meta || {}), simulation: { ...sim, [key]: v } },
    });
  };
  const datasheets = allComps.filter((c) => c.datasheet);

  const projectBody = (
    <>
      <Section id="properties" title="Properties" open={!!openSecs.properties}
        onToggle={() => toggleSec('properties')}>
        <dl className="insp-kv">
          <dt>Name</dt><dd>{project?.name || '—'}</dd>
          <dt>Description</dt><dd>{project?.description || '—'}</dd>
          <dt>Mode</dt><dd>{project ? modeLabel(project.mode) : '—'}</dd>
          <dt>Platform</dt><dd>{project?.targetPlatform || '—'}</dd>
          <dt>Power</dt><dd>{project?.powerSource || '—'}</dd>
          <dt>Board size</dt>
          <dd className="mono">{bb ? `${fmtNum((bb.maxX - bb.minX) / UNIT)} × ${fmtNum((bb.maxY - bb.minY) / UNIT)} mm` : '—'}</dd>
          <dt>Objects</dt>
          <dd className="mono">{allComps.length} parts · {allNets.length} nets · {allWires.length} wires · {allTexts.length} texts</dd>
          <dt>Revision</dt><dd className="mono">rev {project?.revision ?? '—'}</dd>
        </dl>
        <p className="insp-note">Description edits live under Design notes below the Inspector.</p>
      </Section>
      <Section id="sourcing" title="Sourcing" open={!!openSecs.sourcing}
        onToggle={() => toggleSec('sourcing')}>
        <p className="insp-note">Availability and pricing roll up in the BOM panel — open it from the project menu. Select a part to check its part number here.</p>
      </Section>
      <Section id="simulation" title="Simulation" open={!!openSecs.simulation}
        onToggle={() => toggleSec('simulation')}>
        <InsField label="Analysis" value={sim.analysis || 'DC'} mixed={false} multi={false}
          disabled={readOnly} type="select" options={['DC', 'AC', 'Transient']}
          onCommit={commitSim('analysis')} />
        <InsField label="Temperature" value={sim.temp || '27'} mixed={false} multi={false}
          disabled={readOnly} onCommit={commitSim('temp')} />
        <p className="insp-note">Saved with the board — the Simulation dialog holds model coverage and the netlist.</p>
        <button type="button" className="btn btn-ghost btn-sm" onClick={onOpenSim}>Open simulation…</button>
      </Section>
      <Section id="rules" title="Layout rules" open={!!openSecs.rules}
        onToggle={() => toggleSec('rules')}>
        <dl className="insp-kv">
          <dt>Fabricator</dt><dd>{rMeta.fab || 'Custom'}</dd>
          <dt>Min track</dt><dd className="mono">{fmtMm(minTraceMm(rMeta))} mm</dd>
          <dt>Min clearance</dt><dd className="mono">{fmtMm(minClearanceMm(rMeta))} mm</dd>
          <dt>Min drill</dt><dd className="mono">{fmtMm(minDrillMm(rMeta))} mm</dd>
          <dt>Selector rules</dt><dd>{(rMeta.rules || []).length ? `${(rMeta.rules || []).length} active` : 'none'}</dd>
        </dl>
        <p className="insp-note">Global minimums apply to every object; selector rows narrow them down. Checks surface rule findings live.</p>
        <button type="button" className="btn btn-ghost btn-sm" onClick={onEditRules}>Edit rules…</button>
      </Section>
      <Section id="documents" title="Documents" open={!!openSecs.documents}
        onToggle={() => toggleSec('documents')}>
        {datasheets.length ? (
          <ul className="insp-docs">
            {datasheets.slice(0, 8).map((c) => (
              <li key={c.id}>
                <a href={c.datasheet} target="_blank" rel="noreferrer">
                  {refdes.get(c.id) || c.name} — datasheet
                </a>
              </li>
            ))}
          </ul>
        ) : (
          <p className="insp-note">No datasheets linked yet — select a part to add its datasheet and notes.</p>
        )}
      </Section>
    </>
  );

  // ── Selected-object bodies ──────────────────────────────────────────────
  const partProps = (
    <>
      <label className="insp-field">
        <span className="insp-key">Designator</span>
        <span className="insp-val">
          <input className="input insp-input mono" readOnly value={comps.length === 1 ? (refdes.get(comps[0].id) || '—') : `${comps.length} parts`}
            title="Designators follow type and board order" />
        </span>
      </label>
      <InsField label="Type" value={comps[0]?.type || 'generic'} mixed={mixed('type')} multi={multi}
        disabled={readOnly} type="select" options={TYPES} onCommit={commitText('type')} />
      <InsField label="Name" value={comps[0]?.name || ''} mixed={mixed('name')} multi={multi}
        disabled={readOnly} onCommit={commitText('name')} />
      {PART_FIELDS.map(renderField)}
    </>
  );

  const selectedBody = (
    <>
      <Section id="properties" title="Properties" open={!!openSecs.properties}
        onToggle={() => toggleSec('properties')}>
        {counts > 1 ? (
          <p className="insp-note">Mixed selection — select a single object to edit its fields. Quick actions below apply to all {selCount}.</p>
        ) : kind === 'part' ? partProps
          : kind === 'net' ? (
            <>
              <InsField label="Name" value={nets[0]?.name || ''} mixed={mixed('name')} multi={multi}
                disabled={readOnly} onCommit={commitText('name')} />
              {NET_FIELDS.map(renderField)}
            </>
          ) : kind === 'trace' ? (
            <>
              <label className="insp-field">
                <span className="insp-key">Length</span>
                <span className="insp-val">
                  <input className="input insp-input mono" readOnly
                    value={traceLen(wires[0])}
                    title="Measured along the polyline" />
                </span>
              </label>
              {TRACE_FIELDS.map(renderField)}
            </>
          ) : (
            TEXT_FIELDS.map(renderField)
          )}
      </Section>
      <Section id="sourcing" title="Sourcing" open={!!openSecs.sourcing}
        onToggle={() => toggleSec('sourcing')}>
        {kind === 'part' ? (
          comps[0] && comps[0].partNumber ? (
            <>
              <span className="chip chip-ok" title="Part number is set">Part number linked</span>
              <dl className="insp-kv">
                <dt>LCSC</dt><dd><a href={searchUrl('lcsc', comps[0].partNumber)} target="_blank" rel="noreferrer">Search</a></dd>
                <dt>Digi-Key</dt><dd><a href={searchUrl('digikey', comps[0].partNumber)} target="_blank" rel="noreferrer">Search</a></dd>
                <dt>Mouser</dt><dd><a href={searchUrl('mouser', comps[0].partNumber)} target="_blank" rel="noreferrer">Search</a></dd>
                <dt>Alternates</dt><dd><a href={searchUrl('findchips', comps[0].partNumber)} target="_blank" rel="noreferrer">Find alternates</a></dd>
              </dl>
              <p className="insp-note">Catalog searches open live at each distributor — roll-ups live in the BOM panel.</p>
            </>
          ) : (
            <p className="insp-note">Add a part number to search distributors per part — the roll-up lives in the BOM panel.</p>
          )
        ) : (
          <p className="insp-note">Sourcing applies to parts.</p>
        )}
      </Section>
      <Section id="simulation" title="Simulation" open={!!openSecs.simulation}
        onToggle={() => toggleSec('simulation')}>
        {kind === 'part' ? (
          <>
            <InsField label="Model" value={comps[0]?.simModel || ''} mixed={mixed('simModel')} multi={multi}
              disabled={readOnly} onCommit={commitText('simModel')} />
            <p className="insp-note">{comps[0]?.simModel ? 'Model linked — coverage shows it in the Simulation dialog.' : 'No simulation model linked — fill it from the Simulation dialog.'}</p>
          </>
        ) : kind === 'net' ? (
          <p className="insp-note">Nets are probe points — the Simulation dialog lists this net’s members.</p>
        ) : (
          <p className="insp-note">Simulation parameters apply to parts and the project.</p>
        )}
        <button type="button" className="btn btn-ghost btn-sm" onClick={onOpenSim}>Open simulation…</button>
      </Section>
      <Section id="rules" title="Layout rules" open={!!openSecs.rules}
        onToggle={() => toggleSec('rules')}>
        <dl className="insp-kv">
          <dt>Lock</dt><dd>{kind === 'part' ? (allLocked ? 'Locked' : 'Unlocked') : '—'}</dd>
          <dt>Visibility</dt><dd>{objects[0]?.hidden ? 'Hidden' : 'Visible'}</dd>
        </dl>
        {chain && chain.length > 1 ? (
          <div className="rules-chain" role="img"
            aria-label={`Width cascade: ${chain.map((s) => `${fmtMm(s.mm)} ${s.beaten ? 'overridden' : 'active'}`).join(' then ')}`}
            title="Width cascade — superseded values are struck through; last one wins">
            {chain.map((s, i) => (
              <span key={`${s.src}-${i}`} className="chain-part">
                {i > 0 && <span className="chain-arrow" aria-hidden="true">→</span>}
                <span
                  className={`chain-step mono${s.beaten ? ' beaten' : ' active'}${s.label.includes('!important') ? ' imp' : ''}`}
                  title={s.label}
                >
                  {fmtMm(s.mm)}
                  <span className="chain-src">
                    {s.src === 'global' ? 'min' : s.src === 'rule' ? (s.label.includes('!important') ? 'rule !' : 'rule') : s.label.replace(' value', '')}
                  </span>
                </span>
              </span>
            ))}
          </div>
        ) : (
          <p className="insp-note">Only the global minimum applies here — no selector rule matches this object.</p>
        )}
        <button type="button" className="btn btn-ghost btn-sm" onClick={onEditRules}>Edit rules…</button>
      </Section>
      <Section id="documents" title="Documents" open={!!openSecs.documents}
        onToggle={() => toggleSec('documents')}>
        {kind === 'part' ? (
          <>
            <InsField label="Datasheet" value={comps[0]?.datasheet || ''} mixed={mixed('datasheet')} multi={multi}
              disabled={readOnly} onCommit={commitText('datasheet')} />
            {comps[0]?.datasheet && (
              <p className="insp-note"><a href={comps[0].datasheet} target="_blank" rel="noreferrer">Open datasheet</a></p>
            )}
            <label className="field">
              <span className="field-label">Notes</span>
              <textarea
                className="textarea insp-notes"
                rows={2}
                disabled={readOnly}
                title={readOnly ? 'Editing wants a window of at least 1280 × 720' : undefined}
                value={comps[0]?.notes || ''}
                placeholder="Datasheet caveats, substitutions, why this part…"
                onChange={(e) => applyTo((o) => ({ ...o, notes: e.target.value }))}
              />
            </label>
          </>
        ) : (
          <p className="insp-note">Datasheets and notes attach to parts — select one on the canvas.</p>
        )}
      </Section>
    </>
  );

  return (
    <section className="insp" id="ws-inspector" tabIndex={-1} aria-label="Inspector">
      <div className="insp-head">
        <div className="insp-titles">
          <span className="insp-kind">{kindLabel}</span>
          <span className="insp-name" title={nameText}>{nameText}</span>
        </div>
        {counts > 0 && (
          <div className="insp-actions">
            {kind === 'part' || allComps.some((c) => selSet.has(c.id)) ? (
              <button
                type="button"
                className="btn btn-ghost btn-icon"
                aria-label={allLocked ? 'Unlock selection' : 'Lock selection'}
                aria-pressed={allLocked}
                disabled={readOnly}
                title={readOnly ? 'Editing wants a window of at least 1280 × 720' : (allLocked ? 'Unlock' : 'Lock')}
                onClick={toggleLock}
              >
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d={allLocked ? 'M6 11h12v9H6zM8.5 11V7.5a3.5 3.5 0 0 1 7 0V11' : 'M6 11h12v9H6zM8.5 11V7.5a3.5 3.5 0 0 1 6.9-.8'} />
                </svg>
              </button>
            ) : null}
            <button
              type="button"
              className="btn btn-ghost btn-icon"
              aria-label="Duplicate object"
              disabled={readOnly || comps.length === 0}
              title={readOnly ? 'Editing wants a window of at least 1280 × 720' : (comps.length ? 'Duplicate (offset by 4 grid steps)' : 'Select a part to duplicate')}
              onClick={doDuplicate}
            >
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <rect x="9" y="9" width="11" height="11" rx="2" /><path d="M5 15V5a2 2 0 0 1 2-2h10" />
              </svg>
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-icon"
              aria-label="Delete object"
              disabled={readOnly || selCount === 0}
              title={readOnly ? 'Editing wants a window of at least 1280 × 720' : 'Delete'}
              onClick={doDelete}
            >
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3" />
              </svg>
            </button>
          </div>
        )}
      </div>
      <div className="insp-body">
        {counts === 0 ? projectBody : selectedBody}
      </div>
    </section>
  );
}

// Trace length along the polyline in mm (display-only).
function traceLen(wire?: { points: number[] }): string {
  if (!wire) return '—';
  let d = 0;
  for (let i = 2; i < wire.points.length; i += 2) {
    d += Math.hypot(wire.points[i] - wire.points[i - 2], wire.points[i + 1] - wire.points[i - 1]);
  }
  return `${fmtNum(d / UNIT)} mm`;
}
