// Export dialog (spec §9.6, P9a; fabrication P18): a derived pre-export
// checklist gates the downloads (empty design = fail), then the real native
// formats — design JSON, connectivity netlist (same bytes as the Simulation
// dialog export) and BOM CSV (same bytes as the BOM panel export) — and the
// fabrication files, built from the same board the PCB tab draws. A
// fabrication download the board is not ready for is refused with the
// checklist row that says why; a format that is not offered says so.
import { useEffect, useMemo, useState } from 'react';
import { bomGroups, csvFilename, csvOf } from '../canvas/bom';
import { netlistFilename, netlistOf } from '../canvas/sim';
import { listComps, refdesMap } from '../canvas/model';
import type { Design } from '../canvas/model';
import { boardOf } from '../canvas/pcb';
import type { Fab } from '../canvas/fab';
import { copperFor } from '../canvas/fabwork';
import type { CopperResult } from '../canvas/fabwork';
import {
  boardIpc2581, boardStep, boardStl, designExport, designFilename, exportBlocked, exportChecklist, fabBlocked, fabFormats,
  gerberZip, gerberZipFilename, ipc2581Filename, pnpCsv, pnpFilename, stepFilename, stlFilename,
} from './exporters';
import type { FabKey } from './exporters';

export default function ExportDialog({ design, refs, name, revision }: {
  design: Design | undefined;
  refs: Map<string, string>;
  name: string;
  revision: number;
}) {
  // The board and its routed copper, as the PCB tab has them: the board is
  // rebuilt here from the design alone (its own designators, so it matches
  // what the worker routed), the copper comes from the shared per-design
  // answer and is never routed twice.
  const board = useMemo(() => (design ? boardOf(design, refdesMap(listComps(design))) : null), [design]);
  const [routed, setRouted] = useState<{ design: Design; result: CopperResult } | null>(null);
  useEffect(() => {
    if (!design) return;
    let live = true;
    copperFor(design).then((result) => { if (live) setRouted({ design, result }); });
    return () => { live = false; };
  }, [design]);
  const fab: Fab | undefined = board && routed && routed.design === design
    ? { board, routing: routed.result.routing, check: routed.result.check }
    : undefined;
  const hasParts = listComps(design).length > 0;

  const checklist = exportChecklist(design, refs, fab);
  const blocked = exportBlocked(checklist);

  const download = (filename: string, data: string | Uint8Array, mime: string) => {
    const blob = typeof data === 'string'
      ? new Blob([data], { type: `${mime};charset=utf-8` })
      : new Blob([data as BlobPart], { type: mime });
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

  const fabDownload: Record<FabKey, () => void> = {
    gerber: () => fab && download(gerberZipFilename(name), gerberZip(fab, name), 'application/zip'),
    pnp: () => fab && download(pnpFilename(name), pnpCsv(fab.board), 'text/csv'),
    stl: () => fab && download(stlFilename(name), boardStl(fab.board), 'model/stl'),
    step: () => fab && download(stepFilename(name), boardStep(fab.board, name, new Date().toISOString().slice(0, 19)), 'model/step'),
    ipc2581: () => fab && download(ipc2581Filename(name), boardIpc2581(fab, name, revision, `${new Date().toISOString().slice(0, 19)}Z`), 'application/xml'),
  };
  /** Why a ready fabrication format cannot be downloaded right now ('' = it can). */
  const refusal = (key: FabKey): string => {
    if (blocked) return 'Resolve the failed check above first.';
    if (!fab) return 'Routing the board…';
    return fabBlocked(checklist, key) || '';
  };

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
            <li key={c.key} className={`exp-check-item ${c.level}`} data-check={c.key}>
              <span className={`exp-dot ${c.level}`} aria-hidden="true" />
              <span>{c.text}</span>
            </li>
          ))}
          {hasParts && !fab && (
            <li className="exp-check-item pending" data-check="pending">
              <span className="exp-dot" aria-hidden="true" />
              <span>Routing the board to check its copper…</span>
            </li>
          )}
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
        <h3 id="exp-fab-h" className="sim-h">Fabrication</h3>
        <ul className="exp-list exp-fab">
          {fabFormats(board?.layers.length).map((f) => {
            if (!f.ready) {
              return (
                <li key={f.key} className="exp-row exp-row-off" data-format={f.key}>
                  <div className="exp-meta">
                    <span className="exp-name">{f.label}</span>
                    <span className="exp-note">{f.note}</span>
                  </div>
                  <button type="button" className={`btn btn-ghost btn-sm exp-dl-off exp-${f.key}`} disabled title={f.note}>
                    Download
                  </button>
                </li>
              );
            }
            const why = refusal(f.key as FabKey);
            return (
              <li key={f.key} className="exp-row" data-format={f.key}>
                <div className="exp-meta">
                  <span className="exp-name">{f.label}</span>
                  <span className="exp-note">{f.note}</span>
                  {why && fab && !blocked && <span className="exp-refused" role="note">Not available for this board: {why}</span>}
                </div>
                <button
                  type="button" className={`btn btn-soft btn-sm exp-dl exp-${f.key}`}
                  disabled={!!why} title={why || undefined} onClick={fabDownload[f.key as FabKey]}
                >
                  Download
                </button>
              </li>
            );
          })}
        </ul>
        <p className="dock-note exp-foot">
          Fabrication files come from the board on the PCB tab: its footprints, placement and autorouted copper.
          Open the Gerbers in a viewer before ordering. Downloads go to a file in this browser — nothing leaves the studio server.
        </p>
      </section>
    </div>
  );
}
