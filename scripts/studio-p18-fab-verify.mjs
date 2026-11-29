// P18 fabrication exports — read back by tools that are not the Studio.
//
//   node scripts/studio-p18-fab-verify.mjs [--keep] [--python /path/to/python] [--only board,board]
//
// Builds the fabrication files for the shared test boards
// (studio/app/tests/fab-fixtures.mts; the P24 ones are boards whose parts were
// moved after copper was drawn to them, the P25 ones have parts on the bottom
// side, the P26 ones an outline and mounting holes the user set: a rectangle,
// a rounded rectangle, a circle, an L and a rounded L, the P27 ones four
// copper layers) with the Studio's own
// exporters, then
// hands them to independent readers and compares what they see with the
// board model:
//   unzip -t            the zip is a zip and every entry's CRC holds
//   gerbonara           every Gerber and Excellon file parses; pads, tracks,
//                       vias and holes are where the model says, in number
//                       and position; extents and file functions match
//   shapely             the copper rebuilt from the Gerbers alone, pour and
//                       all: its netlist, gaps, and the pour's thermal reliefs.
//                       On a four-layer board the netlist goes through all
//                       four copper files, joined at the plated holes; it is
//                       taken again without the inner two, which must come
//                       apart exactly where the model has copper on them;
//                       no surface-mount pad is on an inner layer and every
//                       plated hole has a pad or via on all four.
//                       The outline file as one closed loop of strokes and
//                       arcs: its area and extent, every piece of copper
//                       inside it by the keep-out, every mounting hole with
//                       board round it.
//                       On a two-sided board: each surface-mount pad on its
//                       own side's copper and mask only, the bottom
//                       silkscreen's lettering the mirror image of the top's,
//                       and bottom bodies below the board in STL and STEP
//   pygerber            a second Gerber parser accepts every layer
//   trimesh, numpy-stl  the STL is closed, faces outward, and each solid's
//                       volume is the analytic one
//   OCP (OpenCASCADE)   the STEP file loads as valid solids of the analytic volume;
//                       the board's volume is the outline's area, as read from
//                       the Gerber, less the drilled holes, times the thickness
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
const { FIXTURES, P19_FIXTURES, P20_FIXTURES, P23_FIXTURES, P24_FIXTURES, P25_FIXTURES, P26_FIXTURES, P27_FIXTURES } = await import(src('tests/fab-fixtures.mts'));
const { listComps, refdesMap } = await import(src('src/canvas/model.ts'));
const { fabOf } = await import(src('src/canvas/fab.ts'));
const exporters = await import(src('src/panels/exporters.ts'));
const { expectations } = await import('./studio-fab-expected.mjs');

const args = process.argv.slice(2);
const keep = args.includes('--keep');
const pyArg = args.indexOf('--python');
const onlyArg = args.indexOf('--only');
const only = onlyArg >= 0 ? String(args[onlyArg + 1] || '').split(',') : null;
const out = fs.mkdtempSync(path.join(os.tmpdir(), 'zaplabs-fab-'));

let total = 0;
let failed = 0;
const ok = (cond, label) => { total += 1; if (!cond) failed += 1; console.log((cond ? '  ✓ ' : '  ✗ ') + label); return !!cond; };

const boards = [];
for (const [name, make] of Object.entries({ ...FIXTURES, ...P19_FIXTURES, ...P20_FIXTURES, ...P23_FIXTURES, ...P24_FIXTURES, ...P25_FIXTURES, ...P26_FIXTURES, ...P27_FIXTURES })) {
  if (only && !only.includes(name)) continue;
  const design = make();
  const fab = fabOf(design, refdesMap(listComps(design)));
  const dir = path.join(out, name);
  fs.mkdirSync(dir);
  const blocked = exporters.fabBlocked(exporters.exportChecklist(design, refdesMap(listComps(design)), fab), 'gerber');
  const below = fab.board.parts.filter((p) => p.side === 'bottom').length;
  console.log(`\n▸ ${name}: ${fab.board.shape.kind === 'auto' ? '' : `${fab.board.shape.text}, `}${fab.board.parts.length} parts${below ? ` (${below} on the bottom)` : ''}, ${fab.routing.routed}/${fab.routing.connections} connections routed, check ${fab.check.ok ? 'passed' : 'FAILED'}${blocked ? ' — Gerber refused, as it should be' : ''}`);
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
    // A board with a part on the bottom has a seventh Gerber, the bottom silkscreen; a board with none must not.
    // A four-layer board has two more, its inner copper layers; a two-layer board must not.
    const inner = fab.board.layers.length - 2;
    const gerbers = (below ? 7 : 6) + inner;
    ok(listing.length === gerbers + 3 && listing.includes('README.txt') && listing.some((n) => /B_Silkscreen\.gbo$/.test(n)) === below > 0
      && listing.filter((n) => /-In\d_Cu\.g\d$/.test(n)).length === inner,
      `unzip lists ${listing.length} entries: ${gerbers} Gerbers${inner ? ` (${inner} of them inner copper layers)` : ''}, 2 drill files and the README`);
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
