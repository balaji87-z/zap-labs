// Bill of materials dialog (spec §10.12, P7e): the grouped parts table with
// quantities, designators, missing-MPN chips, distributor catalog searches,
// find-alternates, CSV export and the "Fix missing with agent" hand-off.
// A derived view — it never writes to the design (agent fixes land through
// the normal proposal flow), so there is no local buffer here.
import type { Design } from '../canvas/model';
import {
  bomGroups, bomQuery, csvFilename, csvOf, fixMpnPrompt, missingGroups, searchUrl,
} from '../canvas/bom';
import type { BomGroup } from '../canvas/bom';

const SOURCES = [
  { id: 'lcsc', label: 'LCSC' },
  { id: 'digikey', label: 'Digi-Key' },
  { id: 'mouser', label: 'Mouser' },
] as const;

export default function BomDialog({ design, refs, name, readOnly, onFix }: {
  design: Design;
  refs: Map<string, string>;
  name: string;
  readOnly: boolean;
  onFix?: (prompt: string) => void;
}) {
  const groups = bomGroups(design, refs);
  const missing = missingGroups(groups);
  const total = groups.reduce((n, g) => n + g.qty, 0);

  const exportCsv = () => {
    const blob = new Blob([csvOf(groups)], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = csvFilename(name);
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  return (
    <div className="bom-panel">
      <div className="bom-top">
        <span className="bom-sum mono" title="Groups collapse identical parts">
          {groups.length} group{groups.length === 1 ? '' : 's'} · {total} part{total === 1 ? '' : 's'}
        </span>
        {missing.length > 0 ? (
          <span className="chip bom-missing" title="Groups with no part number on any member">
            {missing.length} of {groups.length} groups missing MPN
          </span>
        ) : groups.length > 0 ? (
          <span className="chip chip-ok">All groups have part numbers</span>
        ) : null}
        <span className="bom-top-btns">
          <button type="button" className="btn btn-soft btn-sm bom-fix" disabled={readOnly || !missing.length}
            title="Hand the missing groups to the agent to fill in"
            onClick={() => onFix?.(fixMpnPrompt(groups))}>
            Fix missing with agent
          </button>
          <button type="button" className="btn btn-ghost btn-sm bom-export" onClick={exportCsv}>
            Export CSV
          </button>
        </span>
      </div>

      {groups.length === 0 ? (
        <p className="dock-note bom-empty">No parts on this board yet — place components to build the BOM.</p>
      ) : (
        <div className="bom-scroll">
          <table className="bom-table">
            <thead>
              <tr>
                <th scope="col">Qty</th>
                <th scope="col">Refs</th>
                <th scope="col">Part</th>
                <th scope="col">MPN</th>
                <th scope="col">Distributors</th>
                <th scope="col">Alternates</th>
              </tr>
            </thead>
            <tbody>
              {groups.map((g: BomGroup) => {
                const q = bomQuery(g);
                return (
                  <tr key={g.key} className="bom-row">
                    <td className="bom-qty mono">{g.qty}</td>
                    <td className="bom-refs mono" title={g.refs.join(', ')}>{g.refs.join(' ')}</td>
                    <td className="bom-part">
                      <strong>{g.type}</strong>
                      <span>{[g.value, g.footprint].filter(Boolean).join(' · ') || '—'}</span>
                    </td>
                    <td className="bom-mpn">
                      {g.partNumber
                        ? <span className="mono">{g.partNumber}</span>
                        : <span className="chip bom-mpn-missing" title="No part number on this group">MPN missing</span>}
                    </td>
                    <td className="bom-src">
                      {SOURCES.map((s) => (
                        <a key={s.id} href={searchUrl(s.id, q)} target="_blank" rel="noreferrer"
                          aria-label={`Search ${s.label} for ${q}`}>{s.label}</a>
                      ))}
                    </td>
                    <td className="bom-alt">
                      <a href={searchUrl('findchips', q)} target="_blank" rel="noreferrer"
                        aria-label={`Find alternates for ${q}`}>Find alternates</a>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <p className="bom-foot dock-note">
        Groups collapse identical parts (type · value · footprint · MPN). Distributor links open
        each catalog's live search — no stock or price is ever invented here.
      </p>
    </div>
  );
}
