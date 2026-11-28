// P18 fabrication exports — read back by tools that are not the Studio.
//
//   node scripts/studio-p18-fab-verify.mjs [--keep] [--python /path/to/python]
//
// Builds the fabrication files for the shared test boards
// (studio/app/tests/fab-fixtures.mts) with the Studio's own exporters, then
// hands them to independent readers and compares what they see with the
// board model:
//   unzip -t            the zip is a zip and every entry's CRC holds
//   gerbonara           every Gerber and Excellon file parses; pads, tracks,
//                       vias and holes are where the model says, in number
//                       and position; extents and file functions match
//   shapely             the copper rebuilt from the Gerbers alone, pour and
//                       all: its netlist, gaps, and the pour's thermal reliefs
//   pygerber            a second Gerber parser accepts every layer
//   trimesh, numpy-stl  the STL is closed, faces outward, and each solid's
//                       volume is the analytic one
//   OCP (OpenCASCADE)   the STEP file loads as valid solids of the analytic volume
//
// The readers are Python packages. Set them up once:
//   uv venv --python 3.13 /tmp/fab-verify/venv
//   uv pip install --python /tmp/fab-verify/venv/bin/python gerbonara pygerber shapely trimesh numpy-stl cadquery-ocp
// Without them this script says so and exits 0 having checked only the zip;
// `npm test` never depends on it.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = (p) => path.join(ROOT, 'studio', 'app', p);
const { FIXTURES, P19_FIXTURES, P20_FIXTURES } = await import(src('tests/fab-fixtures.mts'));
const { listComps, refdesMap } = await import(src('src/canvas/model.ts'));
const { fabOf } = await import(src('src/canvas/fab.ts'));
const { boardSize, exportX, exportY } = await import(src('src/canvas/pcb.ts'));
const { GERBER_NAMES, MASK_EXPANSION, holesOf } = await import(src('src/canvas/gerber.ts'));
const { silkOf } = await import(src('src/canvas/silk.ts'));
const { FACETS, meshOf, solidsOf, volumeOf } = await import(src('src/canvas/solid.ts'));
const exporters = await import(src('src/panels/exporters.ts'));

const args = process.argv.slice(2);
const keep = args.includes('--keep');
const pyArg = args.indexOf('--python');
const out = fs.mkdtempSync(path.join(os.tmpdir(), 'zaplabs-fab-'));

let total = 0;
let failed = 0;
const ok = (cond, label) => { total += 1; if (!cond) failed += 1; console.log((cond ? '  ✓ ' : '  ✗ ') + label); return !!cond; };

// What the model says each file must hold, in the export frame.
function expectations(fab) {
  const { board, routing } = fab;
  const at = (x, y) => [exportX(board, x), exportY(board, y)];
  const layer = (l) => {
    const pads = board.pads.filter((p) => l === 0 || p.drill > 0);
    const tracks = routing.tracks.filter((t) => t.layer === l);
    return {
      flashes: [
        ...pads.map((p) => [...at(p.x, p.y), p.shape === 'circle' ? 'C' : 'R', p.w, p.h]),
        ...routing.vias.map((v) => [...at(v.x, v.y), 'C', v.d, v.d]),
      ],
      segments: tracks.reduce((n, t) => n + t.pts.length - 1, 0),
      length: tracks.reduce((n, t) => n + t.pts.slice(1).reduce((s, p, i) => s + Math.hypot(p.x - t.pts[i].x, p.y - t.pts[i].y), 0), 0),
      mask: pads.map((p) => [...at(p.x, p.y), p.shape === 'circle' ? 'C' : 'R', p.w + 2 * MASK_EXPANSION, p.h + 2 * MASK_EXPANSION]),
    };
  };
  const silk = silkOf(board);
  const solids = solidsOf(board);
  // A pad's net by name; a pad on no net is its own net.
  const netKey = (p) => (p.net >= 0 ? `net:${p.net}:${board.nets[p.net].name}` : `pad:${p.index}`);
  return {
    size: boardSize(board),
    pads: board.pads.map((p) => [...at(p.x, p.y), netKey(p), p.drill > 0]),
    clearance: Object.fromEntries(board.pads.map((p) => [netKey(p), p.net >= 0 ? routing.rules.nets[p.net].clearance : routing.rules.clearance])),
    defaultClearance: routing.rules.clearance,
    minTrace: routing.rules.minTrace,
    pour: Object.fromEntries((routing.pours || []).map((p) => [p.layer === 0 ? 'top' : 'bottom', {
      net: netKey({ net: p.net }), name: board.nets[p.net].name, rects: p.rects.length, area: p.area, thermalGap: p.thermalGap, relieved: p.relieved,
    }])),
    edge: routing.rules.edge,
    overlaps: board.overlaps.length,
    names: GERBER_NAMES,
    top: layer(0),
    bottom: layer(1),
    silk: { segments: silk.lines.length, dots: silk.dots.map((d) => [...at(d.x, d.y), 'C', d.d, d.d]) },
    plated: holesOf(board, routing, true).map((h) => [...at(h.x, h.y), 'C', h.d, h.d]),
    nonPlated: holesOf(board, routing, false).map((h) => [...at(h.x, h.y), 'C', h.d, h.d]),
    parts: board.parts.map((p) => ({ ref: p.ref, x: exportX(board, p.x), y: exportY(board, p.y), rot: p.rot, mount: p.fp.mount === 'smd' ? 'SMD' : 'THT', pkg: p.fp.id })),
    solids: solids.map((s) => ({ name: s.name, kind: s.kind, exact: volumeOf(s), faceted: volumeOf(s, FACETS), triangles: meshOf(s).length, holes: s.kind === 'plate' ? s.holes.length : 0 })),
    step: typeof exporters.boardStep === 'function',
  };
}

const boards = [];
for (const [name, make] of Object.entries({ ...FIXTURES, ...P19_FIXTURES, ...P20_FIXTURES })) {
  const design = make();
  const fab = fabOf(design, refdesMap(listComps(design)));
  const dir = path.join(out, name);
  fs.mkdirSync(dir);
  const blocked = exporters.fabBlocked(exporters.exportChecklist(design, refdesMap(listComps(design)), fab), 'gerber');
  console.log(`\n▸ ${name}: ${fab.board.parts.length} parts, ${fab.routing.routed}/${fab.routing.connections} connections routed, check ${fab.check.ok ? 'passed' : 'FAILED'}${blocked ? ' — Gerber refused, as it should be' : ''}`);
  // The 3D and placement files do not depend on the copper; the Gerbers do.
  fs.writeFileSync(path.join(dir, 'board.stl'), exporters.boardStl(fab.board));
  fs.writeFileSync(path.join(dir, 'pnp.csv'), exporters.pnpCsv(fab.board));
  if (typeof exporters.boardStep === 'function') fs.writeFileSync(path.join(dir, 'board.step'), exporters.boardStep(fab.board, name));
  if (!blocked) {
    const zip = path.join(dir, 'gerbers.zip');
    fs.writeFileSync(zip, exporters.gerberZip(fab, name));
    const t = spawnSync('unzip', ['-t', zip], { encoding: 'utf8' });
    ok(t.status === 0 && /No errors detected/.test(t.stdout), `unzip -t: ${(t.stdout.match(/No errors detected.*/) || [String(t.stderr || t.error || 'failed').trim()])[0]}`);
    const listing = spawnSync('unzip', ['-Z1', zip], { encoding: 'utf8' }).stdout.trim().split('\n');
    ok(listing.length === 9 && listing.includes('README.txt'), `unzip lists ${listing.length} entries: 6 Gerbers, 2 drill files and the README`);
    fs.mkdirSync(path.join(dir, 'gerbers'));
    spawnSync('unzip', ['-o', '-q', zip, '-d', path.join(dir, 'gerbers')]);
  }
  fs.writeFileSync(path.join(dir, 'expected.json'), JSON.stringify({ name, gerbers: !blocked, ...expectations(fab) }));
  boards.push(name);
}

const candidates = [pyArg >= 0 ? args[pyArg + 1] : null, process.env.FAB_PYTHON, '/tmp/fab-verify/venv/bin/python', 'python3'].filter(Boolean);
const python = candidates.find((p) => spawnSync(p, ['-c', 'import gerbonara, trimesh'], { stdio: 'ignore' }).status === 0);
let pyOk = true;
if (!python) {
  console.log('\nSKIPPED: no Python with gerbonara and trimesh was found, so only the zip was checked.');
  console.log('Set one up (see the top of this file) or pass --python /path/to/python.');
} else {
  const run = spawnSync(python, [path.join(ROOT, 'scripts', 'studio-p18-fab-verify.py'), out, ...boards], { stdio: 'inherit' });
  pyOk = run.status === 0;
}

console.log(`\nP18 fabrication files, Studio side: ${total - failed}/${total}${python ? '' : ' (independent readers skipped)'}`);
if (keep) console.log(`Files kept in ${out}`); else fs.rmSync(out, { recursive: true, force: true });
process.exit(failed === 0 && pyOk ? 0 : 1);
