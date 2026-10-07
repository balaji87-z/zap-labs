// Export dialog (spec §9.6, P9a): a derived pre-export checklist gates the
// downloads (empty design = fail), then the real native formats — design
// JSON, connectivity netlist (same bytes as the Simulation dialog export) and
// BOM CSV (same bytes as the BOM panel export). Fabrication formats are
// listed disabled with their reasons (tooltips + inline text) until the fab
// package ships.
import { bomGroups, csvFilename, csvOf } from '../canvas/bom';
import { netlistFilename, netlistOf } from '../canvas/sim';
import type { Design } from '../canvas/model';
import {
  designExport, designFilename, exportBlocked, exportChecklist, FAB_FORMATS,
} from './exporters';

export default function ExportDialog({ design, refs, name, revision }: {
  design: Design | undefined;
  refs: Map<string, string>;
  name: string;
  revision: number;
}) {
  const checklist = exportChecklist(design, refs);
  const blocked = exportBlocked(checklist);

  const download = (filename: string, text: string, mime: string) => {
    const blob = new Blob([text], { type: `${mime};charset=utf-8` });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const downloadDesign = () => design && download(
    designFilename(name),
    JSON.stringify(designExport(name, revision, design), null, 2),
    'application/json',
  );
  const downloadNetlist = () => download(
    netlistFilename(name),
    netlistOf(design, refs, name),
    'text/plain',
  );
  const downloadBom = () => download(
    csvFilename(name),
    csvOf(bomGroups(design, refs)),
    'text/csv',
  );

  const rows: { key: string; label: string; note: string; onClick: () => void; cls: string }[] = [
    { key: 'json', label: 'Design (JSON)', note: 'The native board file — components, nets, wires, comments, text and stackup, stamped with the name and revision.', onClick: downloadDesign, cls: 'exp-json' },
    { key: 'netlist', label: 'Netlist (text)', note: 'The connectivity netlist the Simulation dialog also exports — parts, then nets with ref.pin members.', onClick: downloadNetlist, cls: 'exp-netlist' },
    { key: 'bom', label: 'BOM (CSV)', note: 'Grouped, flat CSV — Refs, Qty, Type, Value, Footprint, MPN, Manufacturer (same bytes as the BOM panel export).', onClick: downloadBom, cls: 'exp-bom' },
  ];

  return (
    <div className="exp-panel">
      <section className="exp-check" aria-labelledby="exp-check-h">
        <h3 id="exp-check-h" className="sim-h">Pre-export checklist</h3>
        <ul className="exp-check-list">
          {checklist.map((c) => (
            <li key={c.key} className={`exp-check-item ${c.level}`}>
              <span className={`exp-dot ${c.level}`} aria-hidden="true" />
              <span>{c.text}</span>
            </li>
          ))}
        </ul>
        {blocked && (
          <p className="exp-blocked" role="alert">Resolve the failed check before exporting — there is nothing real to download yet.</p>
        )}
      </section>

      <section aria-labelledby="exp-formats-h">
        <h3 id="exp-formats-h" className="sim-h">Native formats</h3>
        <ul className="exp-list">
          {rows.map((r) => (
            <li key={r.key} className="exp-row">
              <div className="exp-meta">
                <span className="exp-name">{r.label}</span>
                <span className="exp-note">{r.note}</span>
              </div>
              <button type="button" className={`btn btn-soft btn-sm exp-dl ${r.cls}`} disabled={blocked} onClick={r.onClick}>
                Download
              </button>
            </li>
          ))}
        </ul>
      </section>

      <section aria-labelledby="exp-fab-h">
        <h3 id="exp-fab-h" className="sim-h">Fabrication <span className="chip exp-fab-chip" title="Planned — not in this release">ships later</span></h3>
        <ul className="exp-list exp-fab">
          {FAB_FORMATS.map((f) => (
            <li key={f.key} className="exp-row exp-row-off">
              <div className="exp-meta">
                <span className="exp-name">{f.label}</span>
                <span className="exp-note">{f.reason}</span>
              </div>
              <button type="button" className={`btn btn-ghost btn-sm exp-dl-off exp-${f.key}`} disabled title={f.reason}>
                Download
              </button>
            </li>
          ))}
        </ul>
        <p className="dock-note exp-foot">
          Downloads go to a file in this browser — nothing leaves the studio server.
        </p>
      </section>
    </div>
  );
}
