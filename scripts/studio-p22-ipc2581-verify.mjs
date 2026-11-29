// P22 IPC-2581 export: read back by tools that are not the Studio.
//
//   node scripts/studio-p22-ipc2581-verify.mjs [--keep] [--verbose] [--tools DIR] [--python /path/to/python] [--offline] [--only board,board]
//
// Builds the IPC-2581 file for the shared test boards
// (studio/app/tests/fab-fixtures.mts) with the Studio's own exporter and hands
// it to readers that share no code with it:
//   1 xmllint         every file validates against the IPC-2581 revision C
//                     schema, key and keyref constraints included
//   2 pcbc            Diode's IPC-2581 tools (an independent parser) read each
//                     file: `info`, `bom`, `cpl` and `assembly` must agree with
//                     the board model on layers, stackup and copper weight,
//                     drills, every part's package, position, rotation and
//                     side, the BOM with each part number and manufacturer,
//                     and where each package pin lands once the part is placed,
//                     mirrored for a part on the bottom; the placement list
//                     pcbc writes must be the Studio's own pick and place
//                     file, row for row
//   3 pcbc + Python   `pcbc ipc2581 gerber` turns each file back into Gerber
//                     and drill files; scripts/studio-p22-ipc2581-verify.py
//                     compares those with the board model the way the P18
//                     verifier compares the Studio's own Gerbers, netlist
//                     extracted from the copper included
//   4 pcbc dfm check  with the `standard` and `jlc` (JLCPCB) design kits, on
//                     each file as the Studio exports it. Advisory: what it
//                     says is printed, it fails nothing here. One control: the
//                     board the Studio refuses for clearance is built anyway
//                     and the check must flag its clearance
//   5 mutations       the file is broken on purpose (the kinds are listed in
//                     MUTATIONS below) and each must be noticed by one of the
//                     checks above
// A four-layer board is held to the same checks on four copper layers: pcbc
// must read back four conductor layers in order, the dielectrics between them
// and a stack-up that adds up to the board's thickness, and its Gerbers of
// the two inner layers go through the readers like the outer ones, the
// netlist being extracted through all four.
//
// Nothing it needs is stored in this repository. The schema and the pcbc
// binary are fetched at run time into --tools DIR (default /tmp/ipc2581) from
// github.com/diodeinc/pcb at v0.4.105, MIT licensed, and their SHA-256 is
// checked; the IPC-2581 Consortium's own host refuses the schema download.
// The Python readers are the P18 ones:
//   uv venv --python 3.13 /tmp/fab-verify/venv
//   uv pip install --python /tmp/fab-verify/venv/bin/python gerbonara pygerber shapely
// --verbose lists every check that noticed each deliberate fault, not only the
// first. When a tool is missing and cannot be fetched (--offline, no network, a
// platform pcbc is not built for) the script says what was NOT CHECKED and
// exits 0; `npm test` never depends on it.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = (p) => path.join(ROOT, 'studio', 'app', p);
const { FIXTURES, P19_FIXTURES, P20_FIXTURES, P22_FIXTURES, P23_FIXTURES, P25_FIXTURES, P26_FIXTURES, P27_FIXTURES } = await import(src('tests/fab-fixtures.mts'));
const { listComps, refdesMap } = await import(src('src/canvas/model.ts'));
const { fabOf } = await import(src('src/canvas/fab.ts'));
const { boardSize, copperLayer, COPPER_WEIGHT_OZ, exportX, exportY, INNER_COPPER_WEIGHT_OZ, padLayers, stackupOf } = await import(src('src/canvas/pcb.ts'));
const { IPC2581_LAYERS } = await import(src('src/canvas/ipc2581.ts'));
const exporters = await import(src('src/panels/exporters.ts'));
const { expectations } = await import('./studio-fab-expected.mjs');

const args = process.argv.slice(2);
const option = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : null);
const keep = args.includes('--keep');
const verbose = args.includes('--verbose');
const offline = args.includes('--offline');
const toolsDir = option('--tools') || process.env.IPC2581_TOOLS || '/tmp/ipc2581';
const out = fs.mkdtempSync(path.join(os.tmpdir(), 'zaplabs-ipc2581-'));

const PCB_TAG = 'v0.4.105';
const XSD = {
  file: 'IPC-2581C.xsd',
  url: `https://raw.githubusercontent.com/diodeinc/pcb/${PCB_TAG}/crates/ipc2581/IPC-2581C.xsd`,
  sha256: '17dd88489762b733a22fd235ccb0183126324c156903056d725d11fb4c996602',
};
const PCBC = {
  'darwin-arm64': ['pcbc-aarch64-apple-darwin', '479badf6281b6308e9d4584cec323694ece30da1ad7b3766c7280d05cae8e036'],
  'linux-arm64': ['pcbc-aarch64-unknown-linux-gnu', 'c0e3e1823a0ed5134da6a1efba49394626d7ec0ec6796a2aecc6c301e4b3f2c2'],
  'linux-x64': ['pcbc-x86_64-unknown-linux-gnu', 'e35d6f3804a2188e9e160a25e42249dd0801b27b4d095c525bec62ece0fce3c4'],
};
const PDKS = ['standard', 'jlc'];

let total = 0;
let failed = 0;
const ok = (cond, label) => { total += 1; if (!cond) failed += 1; console.log((cond ? '  ✓ ' : '  ✗ ') + label); return !!cond; };
const note = (text) => console.log(`  - ${text}`);
const near = (a, b, tol = 1e-6) => Math.abs(a - b) <= tol;
const sha256 = (file) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');

// ── tools ───────────────────────────────────────────────────────────────────────

/** A file in the tools directory with the pinned SHA-256, fetched if it is not there. Returns its path or a reason. */
async function tool(file, url, digest, executable = false) {
  const at = path.join(toolsDir, file);
  if (fs.existsSync(at) && sha256(at) === digest) return { path: at };
  if (fs.existsSync(at)) return { why: `${at} is not the pinned file (SHA-256 ${sha256(at).slice(0, 12)}…, expected ${digest.slice(0, 12)}…)` };
  if (offline) return { why: `${at} is missing and --offline was given` };
  try {
    const res = await fetch(url);
    if (!res.ok) return { why: `${url} answered ${res.status}` };
    const bytes = Buffer.from(await res.arrayBuffer());
    const got = createHash('sha256').update(bytes).digest('hex');
    if (got !== digest) return { why: `${url} is not the pinned file (SHA-256 ${got.slice(0, 12)}…, expected ${digest.slice(0, 12)}…)` };
    fs.mkdirSync(path.dirname(at), { recursive: true });
    fs.writeFileSync(at, bytes);
    if (executable) fs.chmodSync(at, 0o755);
    return { path: at };
  } catch (error) {
    return { why: `could not fetch ${url}: ${error.message}` };
  }
}

const xmllintBin = ['/usr/bin/xmllint', 'xmllint'].find((p) => spawnSync(p, ['--version'], { stdio: 'ignore' }).status === 0);
const xsd = await tool(XSD.file, XSD.url, XSD.sha256);
const asset = PCBC[`${process.platform}-${process.arch}`];
const pcbcTool = asset
  ? await tool(path.join('bin', asset[0]), `https://github.com/diodeinc/pcb/releases/download/${PCB_TAG}/${asset[0]}`, asset[1], true)
  : { why: `pcbc ${PCB_TAG} is not built for ${process.platform}-${process.arch}` };
const pcbcWorks = pcbcTool.path && spawnSync(pcbcTool.path, ['ipc2581', '--help'], { stdio: 'ignore' }).status === 0;
if (pcbcTool.path && !pcbcWorks) pcbcTool.why = `${pcbcTool.path} does not run on this machine`;
const pythonCandidates = [option('--python'), process.env.FAB_PYTHON, '/tmp/fab-verify/venv/bin/python', 'python3'].filter(Boolean);
const python = pythonCandidates.find((p) => spawnSync(p, ['-c', 'import gerbonara, shapely'], { stdio: 'ignore' }).status === 0);

const can = { xsd: !!(xmllintBin && xsd.path), pcbc: !!pcbcWorks, gerbers: !!(pcbcWorks && python) };

const xmllint = (file) => {
  const r = spawnSync(xmllintBin, ['--noout', '--schema', xsd.path, file], { encoding: 'utf8' });
  return { ok: r.status === 0, text: (r.stderr || '').trim().split('\n').filter((l) => !/ (validates|fails to validate)$/.test(l)).slice(0, 2).join(' | ') };
};
const pcbc = (...argv) => spawnSync(pcbcTool.path, ['ipc2581', ...argv], { encoding: 'utf8', maxBuffer: 1 << 29 });
const json = (run) => { try { return JSON.parse(run.stdout); } catch { return null; } };

// ── what the model says ────────────────────────────────────────────────────────────

const STAMP = '2026-11-27T12:00:00Z';
const REVISION = 3;
const sizesOf = (list) => {
  const counts = new Map();
  for (const d of list) counts.set(d, (counts.get(d) || 0) + 1);
  return [...counts].sort((a, b) => a[0] - b[0]).map(([d, n]) => `${d}x${n}`).join(' ');
};

/** The net, pin and track facts pcbc must hand back, by the names the model uses. */
function netFacts(fab) {
  const { board, routing } = fab;
  const name = (i) => (i >= 0 ? board.nets[i].name : null);
  const layer = (l) => {
    const tracks = {};
    for (const t of routing.tracks) {
      if (t.layer !== l) continue;
      tracks[name(t.net)] = (tracks[name(t.net)] || 0) + t.pts.slice(1).reduce((s, p, i) => s + Math.hypot(p.x - t.pts[i].x, p.y - t.pts[i].y), 0);
    }
    return {
      pads: board.pads.filter((p) => padLayers(p, board.layers).includes(l)).map((p) => [exportX(board, p.x), exportY(board, p.y), board.parts[p.part].ref, p.num, name(p.net)]),
      vias: routing.vias.map((v) => [exportX(board, v.x), exportY(board, v.y), name(v.net)]),
      tracks,
    };
  };
  // By the name the Python readers call each layer: top, inner 1, inner 2, bottom.
  return Object.fromEntries(board.layers.map((l) => [copperLayer(l, board.layers).name, layer(l)]));
}

// ── the readers ────────────────────────────────────────────────────────────────────
// Each takes the IPC-2581 file and the board it should describe and reports
// through `say(cond, label)`, so the same checks run on the real files (and
// print) and on the broken ones (and are only counted).

function csvRows(text) {
  const rows = [];
  for (const line of text.trim().split('\n')) {
    const cells = [];
    const re = /(?:^|,)(?:"((?:[^"]|"")*)"|([^,]*))/g;
    let m;
    while ((m = re.exec(line))) cells.push(m[1] !== undefined ? m[1].replace(/""/g, '"') : m[2]);
    rows.push(cells);
  }
  const head = rows.shift() || [];
  return rows.map((r) => Object.fromEntries(head.map((h, i) => [h, r[i]])));
}

function readByPcbc(file, fab, say) {
  const { board, routing } = fab;
  const size = boardSize(board);
  const byRef = new Map(board.parts.map((p) => [p.ref, p]));
  const L = IPC2581_LAYERS;
  const below = board.parts.filter((p) => p.side === 'bottom');
  const sideOf = (p) => (p.side === 'bottom' ? 'bottom' : 'top');
  // Every sheet of the stack-up is a layer, then two soldermasks, the top silkscreen and the drill layer;
  // a board with a part on the bottom has the bottom silkscreen too.
  const sheets = stackupOf(board.layers);
  const copper = board.layers.length;
  const layers = sheets.length + 4 + (below.length ? 1 : 0);

  const info = json(pcbc('info', '-f', 'json', file));
  if (!say(!!info, 'pcbc ipc2581 info reads the file')) return;
  say(info.revision === 'C' && info.mode === 'ASSEMBLY' && info.source_units === 'MILLIMETER', `info: IPC-2581 revision ${info.revision}, ${info.mode}, ${info.source_units}`);
  const stack = (info.stackup_details?.layers || []).map((l) => `${l.name}:${l.kind}:${l.thickness_mm}`).join(' ');
  const wantStack = sheets.map((sh) => `${sh.name}:${sh.kind}:${Math.round(sh.thickness * 1e6) / 1e6}`).join(' ');
  const inner = info.stackup_details?.inner_copper_nominal_oz;
  say(info.layers?.copper === copper && info.layers?.total === layers && stack === wantStack
    && near(info.stackup?.overall_thickness_mm, board.thickness) && info.stackup_details?.outer_copper_nominal_oz === COPPER_WEIGHT_OZ
    && (copper === 4 ? inner === INNER_COPPER_WEIGHT_OZ : inner == null)
    && near((info.stackup_details?.layers || []).reduce((n, l) => n + l.thickness_mm, 0), board.thickness),
  `info: ${layers} layers, ${copper} of them copper; stackup ${stack}; ${info.stackup?.overall_thickness_mm} mm overall, which is what the sheets add up to; pcbc names the outer copper ${info.stackup_details?.outer_copper_nominal_oz} oz${copper === 4 ? ` and the inner ${inner} oz` : ''}`);
  say(near(info.board_dimensions?.width_mm, size.w) && near(info.board_dimensions?.height_mm, size.h), `info: board ${info.board_dimensions?.width_mm} x ${info.board_dimensions?.height_mm} mm, the model's outline`);
  const smt = board.parts.filter((p) => p.fp.mount === 'smd').length;
  say(info.components?.total === board.parts.length && info.components?.smt === smt && info.components?.tht === board.parts.length - smt && info.nets?.count === board.nets.filter((n) => n.pads.length).length,
    `info: ${info.components?.total} components (${info.components?.smt} SMT, ${info.components?.tht} through-hole), ${info.nets?.count} nets`);
  const drills = Object.fromEntries((info.drills?.distribution || []).map((d) => [d.type, d.sizes.map((s) => `${s.diameter_mm}x${s.count}`).join(' ')]));
  const want = {
    Via: sizesOf(routing.vias.map((v) => v.drill)), Plated: sizesOf(board.pads.filter((p) => p.drill > 0).map((p) => p.drill)), NonPlated: sizesOf(board.holes.map((h) => h.d)),
  };
  say(['Via', 'Plated', 'NonPlated'].every((k) => (drills[k] || '') === want[k]),
    `info: holes by kind and size: via ${drills.Via || 'none'}; plated ${drills.Plated || 'none'}; non-plated ${drills.NonPlated || 'none'}`);
  const placed = info.component_placements || [];
  say(placed.length === board.parts.length && placed.every((c) => {
    const p = byRef.get(c.designator);
    return p && c.package === p.fp.id && c.pin_count === p.pads.length && c.side === sideOf(p).toUpperCase() && c.layer_ref === (p.side === 'bottom' ? L.bottomCopper : L.topCopper)
      && c.mount_type === (p.fp.mount === 'smd' ? 'SMT' : 'THT') && c.dnp === false;
  }), `info: every designator with its package, pin count and mount type, ${below.length ? `${below.length} on the bottom side and ${placed.length - below.length} on the top` : `on the top side (${placed.length})`}`);
  // Parts are one BOM item exactly when the Studio groups them: same type, name, value, package, part number and manufacturer.
  const group = (p) => JSON.stringify([p.type, p.name, p.value, p.fp.id, p.fp.generic, p.partNumber, p.manufacturer]);
  const itemOf = new Map(placed.map((c) => [c.designator, c.mpn]));
  say(board.parts.every((a) => board.parts.every((b) => (group(a) === group(b)) === (itemOf.get(a.ref) === itemOf.get(b.ref)))) && placed.every((c) => c.mpn),
    `info: parts share a BOM item exactly when the model groups them (${new Set(itemOf.values()).size} items)`);

  const bom = json(pcbc('bom', '--offline', '-f', 'json', file));
  say(Array.isArray(bom) && bom.length === board.parts.length && bom.every((row) => {
    const p = byRef.get(row.designator);
    return p && row.package === p.fp.id && (row.value || '') === p.value && (row.description || '') === p.name && (row.Note || '') === (p.fp.generic ? 'generic pin header' : '');
  }), `pcbc ipc2581 bom: ${bom?.length} rows, each designator with the model's value, package and name; generic headers noted`);
  // A manufacturer reaches the reader only beside a part number: the approved-vendor list is keyed by one.
  const numbered = board.parts.filter((p) => p.partNumber);
  say(Array.isArray(bom) && bom.every((row) => {
    const p = byRef.get(row.designator);
    return p && (row.mpn || '') === p.partNumber && (row.manufacturer || '') === (p.partNumber ? p.manufacturer : '');
  }), `pcbc ipc2581 bom: ${numbered.length} of ${board.parts.length} parts have a part number and pcbc reads each one back, ${numbered.filter((p) => p.manufacturer).length} with the manufacturer the design names; the other ${board.parts.length - numbered.length} come back with neither`);

  // pcbc writes rotations the way a KiCad position file does. For a top part that is the board's own rotation; for a
  // bottom part it is the footprint flipped top to bottom and then turned, half a turn from the board's (pnpRotation).
  const turn = (v) => ((Number(v) % 360) + 360) % 360;
  const cpl = csvRows(pcbc('cpl', file).stdout || '');
  say(cpl.length === board.parts.length && cpl.every((row) => {
    const p = byRef.get(row.Designator);
    return p && near(Number(row['Mid X']), exportX(board, p.x)) && near(Number(row['Mid Y']), exportY(board, p.y))
      && near(turn(row.Rotation), p.side === 'bottom' ? (p.rot + 180) % 360 : p.rot) && row.Layer === sideOf(p) && row.Val === p.value && row.Package === p.fp.id;
  }), `pcbc ipc2581 cpl: ${cpl.length} placements, each at the model's centre and rotation, ${below.length ? `${below.length} on the bottom` : 'on top'} (${board.parts.filter((p) => p.rot).length} turned)`);
  // The Studio's own pick and place file against the one pcbc wrote from the IPC-2581 file: two files, two routes, one placement.
  const pnp = new Map(csvRows(exporters.pnpCsv(board)).map((row) => [row.Ref, row]));
  say(pnp.size === cpl.length && cpl.every((row) => {
    const own = pnp.get(row.Designator);
    return own && near(Number(own['X(mm)']), Number(row['Mid X']), 5.1e-4) && near(Number(own['Y(mm)']), Number(row['Mid Y']), 5.1e-4)
      && near(turn(own['Rotation(deg)']), turn(row.Rotation)) && own.Side === row.Layer;
  }), `the Studio's pick and place file and pcbc's placement list agree row for row: position, rotation and side of ${cpl.length} parts${below.length ? `, ${below.length} of them on the bottom` : ''}`);

  const asm = json(pcbc('assembly', file));
  if (!say(!!asm && asm.readiness === 'ready' && asm.diagnostics.length === 0, `pcbc ipc2581 assembly: readiness ${asm?.readiness}, ${asm?.diagnostics?.length} diagnostics`)) return;
  const smdPads = board.pads.filter((p) => !(p.drill > 0)).length;
  say(asm.summary.terminations.total === board.pads.length && asm.summary.terminations.surface_on_included_populated_components === smdPads
    && asm.summary.terminations.through_on_included_populated_components === board.pads.length - smdPads && asm.summary.packages === new Set(board.parts.map((p) => p.fp.id)).size,
  `assembly: ${asm.summary.terminations.total} terminations (${smdPads} surface, ${board.pads.length - smdPads} through), ${asm.summary.packages} packages`);
  // pcbc's own reading of package pin, component transform and pad: the pin, moved by the transform, must be the pad.
  const packages = new Map(asm.packages.map((p) => [p.id, p]));
  const terminations = new Map(asm.terminations.map((t) => [t.id, t]));
  let worst = 0;
  let pins = 0;
  let model = true;
  let handed = true;
  for (const c of asm.components) {
    const [m11, m12, m21, m22, tx, ty] = c.transform;
    // A top part is turned; a bottom part is turned and mirrored, which is what a negative determinant says.
    handed = handed && near(m11 * m22 - m12 * m21, byRef.get(c.reference_designator)?.side === 'bottom' ? -1 : 1);
    const local = new Map((packages.get(c.package_id)?.pins || []).map((p) => [p.number, p.location_mm]));
    const part = byRef.get(c.reference_designator);
    for (const id of c.termination_ids) {
      const t = terminations.get(id);
      const p = local.get(t.pin);
      if (!p) { worst = Infinity; continue; }
      pins += 1;
      worst = Math.max(worst, Math.abs(m11 * p.x + m12 * p.y + tx - t.location_mm.x), Math.abs(m21 * p.x + m22 * p.y + ty - t.location_mm.y));
      const pad = part && part.pads.map((i) => board.pads[i]).find((q) => q.num === t.pin);
      model = model && !!pad && near(exportX(board, pad.x), t.location_mm.x) && near(exportY(board, pad.y), t.location_mm.y);
    }
  }
  say(pins === board.pads.length && worst < 1e-6 && model,
    `assembly: each of the ${pins} package pins, moved by its part's position and rotation as pcbc reads them, lands on that pin's pad, where the model has it (worst ${worst.toExponential(1)} mm)`);
  if (below.length) {
    say(handed, `assembly: pcbc places the ${below.length} bottom parts mirrored (a reflection) and the ${board.parts.length - below.length} top parts not (a rotation)`);
  }
}

const FILE_FUNCTIONS = {
  topCopper: 'Copper,L1,Top', bottomCopper: 'Copper,L2,Bot', topMask: 'Soldermask,Top', bottomMask: 'Soldermask,Bot',
  topSilk: 'Legend,Top', outline: 'Profile,NP', plated: 'Plated,1,2,PTH', nonPlated: 'NonPlated,1,2,NPTH',
};
// Only a board with a part on the bottom has this one.
const BOTTOM_SILK = { bottomSilk: 'Legend,Bot' };

/** The X2 file function of every file pcbc should write for a board with these copper layers, by the readers' key for it. */
function fileFunctions(board) {
  if (board.layers.length === 2) return { ...FILE_FUNCTIONS };
  const n = board.layers.length;
  const copper = Object.fromEntries(board.layers.map((l) => {
    const c = copperLayer(l, board.layers);
    return [c.inner ? `inner${c.position - 1}Copper` : c.side === 'top' ? 'topCopper' : 'bottomCopper', c.gerberFunction];
  }));
  return { ...FILE_FUNCTIONS, ...copper, plated: `Plated,1,${n},PTH`, nonPlated: `NonPlated,1,${n},NPTH` };
}

/** pcbc turns the file into Gerber and drill files; returns where each layer went, for the Python readers. */
function gerbersByPcbc(file, fab, dir, say) {
  const gerbers = path.join(dir, 'gerbers');
  const run = pcbc('gerber', file, '-o', gerbers);
  if (!say(run.status === 0, `pcbc ipc2581 gerber exports the file${run.status === 0 ? '' : `: ${(run.stderr || '').trim().split('\n').pop()}`}`)) return false;
  let job = null;
  try { job = JSON.parse(fs.readFileSync(path.join(gerbers, 'job.gbrjob'), 'utf8')); } catch { /* reported below */ }
  const files = new Map((job?.FilesAttributes || []).map((f) => [f.FileFunction, f.Path]));
  const wanted = fab.board.parts.some((p) => p.side === 'bottom') ? { ...fileFunctions(fab.board), ...BOTTOM_SILK } : fileFunctions(fab.board);
  // pcbc writes a non-plated drill file only when there is such a hole.
  if (!fab.board.holes.length) delete wanted.nonPlated;
  const names = Object.fromEntries(Object.entries(wanted).map(([key, fn]) => [key, files.get(fn)]));
  const complete = files.size === Object.keys(wanted).length && Object.values(names).every((n) => n && fs.existsSync(path.join(gerbers, n)));
  say(complete, `it writes the layers the model has and no others: ${[...files.keys()].join('; ')}`);
  if (!complete) return false;
  fs.writeFileSync(path.join(dir, 'expected.json'), JSON.stringify({ ...expectations(fab), names, ipc: netFacts(fab) }));
  return true;
}

/** The Python readers over a list of board directories: { name: [{ ok, label }] }. */
function readGerbers(names, print) {
  const run = spawnSync(python, [path.join(ROOT, 'scripts', 'studio-p22-ipc2581-verify.py'), out, ...names], { encoding: 'utf8', maxBuffer: 1 << 28 });
  if (print) process.stdout.write(run.stdout);
  if (run.stderr.trim() && (print || run.status === null)) process.stderr.write(run.stderr);
  const by = {};
  let current = null;
  for (const line of run.stdout.split('\n')) {
    const head = /^\u25b8 ([^:]+):/.exec(line);
    if (head) { current = head[1]; by[current] = []; continue; }
    const m = /^ {2}([\u2713\u2717]) (.*)$/.exec(line);
    if (m && current) by[current].push({ ok: m[1] === '\u2713', label: m[2] });
  }
  const tally = /independent readers: (\d+)\/(\d+)/.exec(run.stdout);
  return { by, passed: tally ? Number(tally[1]) : 0, total: tally ? Number(tally[2]) : 0, crashed: !tally };
}

const DFM = [];
/** The design-kit checks on the file as the Studio exported it. */
function dfm(name, file) {
  let ran = true;
  for (const pdk of PDKS) {
    const report = json(pcbc('dfm', 'check', '--pdk', pdk, file));
    const s = report?.summary;
    if (!s) { ran = false; note(`dfm ${pdk}: no report`); continue; }
    const open = report.rules.filter((r) => r.status !== 'pass' && r.status !== 'not_applicable');
    note(`dfm ${pdk} (profile ${report.pdk.profile}): verdict ${report.verdict}; ${s.rules_configured} rules: ${s.rules_passed} passed, ${s.rules_warned} warned, ${s.rules_failed} failed, `
      + `${s.rules_not_applicable} not applicable, ${s.rules_incomplete} not evaluated; ${s.findings} findings (${s.errors} errors, ${s.warnings} warnings)`);
    for (const r of open) note(`    ${r.status}: ${r.id}, "${r.finding_title}", ${r.finding_count} finding${r.finding_count === 1 ? '' : 's'}, limit ${r.limit?.pdk_value}${r.skip_reason ? ` (${r.skip_reason})` : ''}`);
    DFM.push({ name, pdk, verdict: report.verdict, ...s, open: open.map((r) => `${r.status} ${r.id} x${r.finding_count}`) });
  }
  ok(ran, `pcbc ipc2581 dfm check ran on the exported file with the ${PDKS.join(' and ')} design kits (advisory: printed above, nothing it finds fails this script)`);
}

// ── the file, broken on purpose ────────────────────────────────────────────────────
// Each returns the changed text, or null when the file has nothing to break
// that way. `schema` says whether the result must still be valid IPC-2581 (so
// the fault is one only a reader that understands the board can see).

const num = (v) => String(Math.round(v * 1e6) / 1e6);
const MUTATIONS = [
  {
    key: 'pad-net', what: 'one pad loses its net', schema: true,
    apply: (x) => {
      const m = /( *)<Set net="[^"]*" padUsage="TERMINATION">\n( *<Pad [\s\S]*?<\/Pad>\n)(?= *<Pad )/.exec(x);
      return m && `${x.slice(0, m.index)}${m[1]}<Set padUsage="TERMINATION">\n${m[2]}${m[1]}</Set>\n${m[0].slice(0, m[0].length - m[2].length)}${x.slice(m.index + m[0].length)}`;
    },
  },
  {
    key: 'via-shift', what: 'a via moves 0.3 mm (both pads and its hole)', schema: true,
    apply: (x) => {
      const m = /<Set net="[^"]*" padUsage="VIA">\s*<Pad [^>]*>\s*<Location x="([^"]*)" y="([^"]*)"\/>/.exec(x);
      if (!m) return null;
      const moved = num(Number(m[1]) + 0.3);
      return x.split(`<Location x="${m[1]}" y="${m[2]}"/>`).join(`<Location x="${moved}" y="${m[2]}"/>`)
        .replace(new RegExp(`(platingStatus="VIA" plusTol="0" minusTol="0" x=")${m[1].replace('.', '\\.')}(" y="${m[2].replace('.', '\\.')}")`), `$1${moved}$2`);
    },
  },
  {
    key: 'pour-lost', what: 'the ground pour is left out', schema: true,
    apply: (x) => { const m = / *<Set net="[^"]*">\n *<Features>\n *<Contour>[\s\S]*?\n *<\/Set>\n/.exec(x); return m && x.replace(m[0], ''); },
  },
  {
    key: 'track-net', what: 'a track is put on another net', schema: true,
    apply: (x) => {
      const m = /<Set net="([^"]*)">\s*<Features>\s*<Polyline>/.exec(x);
      const other = m && [...x.matchAll(/<LogicalNet name="([^"]*)"/g)].map((n) => n[1]).find((n) => n !== m[1]);
      return m && other ? x.replace(m[0], m[0].replace(`net="${m[1]}"`, `net="${other}"`)) : null;
    },
  },
  {
    key: 'track-moved', what: 'a track starts 1 mm from where it should', schema: true,
    apply: (x) => { const m = /(<Polyline>\s*<PolyBegin x=")([^"]*)(")/.exec(x); return m && x.replace(m[0], `${m[1]}${num(Number(m[2]) + 1)}${m[3]}`); },
  },
  {
    key: 'part-turned', what: 'a part is turned a quarter turn', schema: true,
    apply: (x) => {
      const m = /(<Component [^>]*>\n)( *)(<Xform rotation="([^"]*)"\/>\n *)?(<Location )/.exec(x);
      return m && x.replace(m[0], `${m[1]}${m[2]}<Xform rotation="${(Number(m[4] || 0) + 90) % 360}"/>\n${m[2]}${m[5]}`);
    },
  },
  {
    key: 'mirror-lost', what: 'a bottom part is no longer mirrored', schema: true,
    apply: (x) => { const m = /(<Component [^>]*>\n *<Xform[^>]*?) mirror="true"/.exec(x); return m && x.replace(m[0], m[1]); },
  },
  {
    key: 'side-swapped', what: 'a bottom part is put on the top layer', schema: true,
    apply: (x) => { const m = /(<Component [^>]*layerRef=")B_Cu(")/.exec(x); return m && x.replace(m[0], `${m[1]}F_Cu${m[2]}`); },
  },
  {
    key: 'hole-unplated', what: 'a plated hole is marked non-plated', schema: true,
    apply: (x) => { const m = /(<Hole name="[^"]*" diameter="[^"]*" platingStatus=")PLATED"/.exec(x); return m && x.replace(m[0], `${m[1]}NONPLATED"`); },
  },
  {
    key: 'pin-dangling', what: 'a net names a part the BOM does not have', schema: false,
    apply: (x) => { const m = /(<LogicalNet [^>]*>\s*<PinRef componentRef=")[^"]*"/.exec(x); return m && x.replace(m[0], `${m[1]}NOT_A_PART"`); },
  },
  {
    key: 'number-moved', what: 'two BOM items trade part numbers', schema: true,
    apply: (x) => {
      const items = [...x.matchAll(/<AvlItem OEMDesignNumber="([^"]*)">/g)];
      if (items.length < 2) return null;
      const [a, b] = items;
      return `${x.slice(0, a.index)}<AvlItem OEMDesignNumber="${b[1]}">${x.slice(a.index + a[0].length, b.index)}<AvlItem OEMDesignNumber="${a[1]}">${x.slice(b.index + b[0].length)}`;
    },
  },
  {
    key: 'maker-lost', what: 'a part number loses its manufacturer', schema: true,
    apply: (x) => { const m = /<AvlVendor enterpriseRef="MANUFACTURER_\d+"\/>/.exec(x); return m && x.replace(m[0], '<AvlVendor enterpriseRef="UNKNOWN"/>'); },
  },
  {
    key: 'edge-moved', what: 'the right-hand edge of the board is moved 12 mm in, over the copper', schema: true, outline: true,
    apply: (x) => {
      const m = /<Profile>[\s\S]*?<\/Profile>/.exec(x);
      const right = m && Math.max(...[...m[0].matchAll(/ x="([^"]*)"/g)].map((p) => Number(p[1])));
      return m && x.replace(m[0], m[0].split(` x="${num(right)}"`).join(` x="${num(right - 12)}"`));
    },
  },
  {
    key: 'plane-lost', what: 'the plane on the inner layer under the top is left out', schema: true, inner: true,
    apply: (x) => {
      const layer = /<LayerFeature layerRef="In1_Cu">[\s\S]*?<\/LayerFeature>/.exec(x);
      const set = layer && / *<Set net="[^"]*">\n *<Features>\n *<Contour>[\s\S]*?\n *<\/Set>\n/.exec(layer[0]);
      return set ? x.replace(layer[0], layer[0].replace(set[0], '')) : null;
    },
  },
  {
    key: 'inner-swapped', what: 'the copper of the two inner layers changes places', schema: true, inner: true,
    apply: (x) => {
      if (!/<LayerFeature layerRef="In1_Cu">/.test(x) || !/<LayerFeature layerRef="In2_Cu">/.test(x)) return null;
      return x.replace('<LayerFeature layerRef="In1_Cu">', '<LayerFeature layerRef="@">').replace('<LayerFeature layerRef="In2_Cu">', '<LayerFeature layerRef="In1_Cu">').replace('<LayerFeature layerRef="@">', '<LayerFeature layerRef="In2_Cu">');
    },
  },
  {
    key: 'inner-land-lost', what: 'a via has no pad on the inner layer under the top', schema: true, inner: true,
    apply: (x) => {
      const layer = /<LayerFeature layerRef="In1_Cu">[\s\S]*?<\/LayerFeature>/.exec(x);
      const via = layer && / *<Set net="[^"]*" padUsage="VIA">[\s\S]*?<\/Set>\n/.exec(layer[0]);
      return via ? x.replace(layer[0], layer[0].replace(via[0], '')) : null;
    },
  },
  {
    key: 'inner-track-lost', what: 'a track on an inner layer is left out', schema: true, inner: true,
    apply: (x) => {
      for (const ref of ['In1_Cu', 'In2_Cu']) {
        const layer = new RegExp(`<LayerFeature layerRef="${ref}">[\\s\\S]*?<\\/LayerFeature>`).exec(x);
        const track = layer && / *<Set net="[^"]*">\n *<Features>\n *<Polyline>[\s\S]*?<\/Set>\n/.exec(layer[0]);
        if (track) return x.replace(layer[0], layer[0].replace(track[0], ''));
      }
      return null;
    },
  },
  {
    key: 'stack-reordered', what: 'the stack-up lists the two inner copper layers in the other order', schema: true, inner: true,
    apply: (x) => {
      const a = /<StackupLayer layerOrGroupRef="In1_Cu"[^>]*sequence="(\d+)"\/>/.exec(x);
      const b = /<StackupLayer layerOrGroupRef="In2_Cu"[^>]*sequence="(\d+)"\/>/.exec(x);
      return a && b ? x.replace(a[0], a[0].replace('In1_Cu', '@')).replace(b[0], b[0].replace('In2_Cu', 'In1_Cu')).replace('layerOrGroupRef="@"', 'layerOrGroupRef="In2_Cu"') : null;
    },
  },
  {
    key: 'prepreg-thinner', what: 'a prepreg is 0.1 mm thinner than the stack-up needs to add up', schema: true, inner: true,
    apply: (x) => { const m = /(<StackupLayer layerOrGroupRef="Prepreg_1" thickness=")([^"]*)"/.exec(x); return m && x.replace(m[0], `${m[1]}${num(Number(m[2]) - 0.1)}"`); },
  },
  {
    key: 'curve-turned', what: 'an arc of the outline is turned the other way round', schema: true, outline: true,
    apply: (x) => {
      const m = /<Profile>[\s\S]*?<\/Profile>/.exec(x);
      const c = m && /(<PolyStepCurve [^>]*clockwise=")false"/.exec(m[0]);
      return c && x.replace(m[0], m[0].replace(c[0], `${c[1]}true"`));
    },
  },
];

// ── run ─────────────────────────────────────────────────────────────────────────

const exported = [];     // { name, fab, xml, dir, file }
let refused = 0;
const only = option('--only') ? option('--only').split(',') : null;
for (const [name, make] of Object.entries({ ...FIXTURES, ...P19_FIXTURES, ...P20_FIXTURES, ...P22_FIXTURES, ...P23_FIXTURES, ...P25_FIXTURES, ...P26_FIXTURES, ...P27_FIXTURES })) {
  if (only && !only.includes(name)) continue;
  const design = make();
  const refs = refdesMap(listComps(design));
  const fab = fabOf(design, refs);
  const checklist = exporters.exportChecklist(design, refs, fab);
  const blocked = exporters.fabBlocked(checklist, 'ipc2581');
  const under = fab.board.parts.filter((p) => p.side === 'bottom').length;
  console.log(`\n\u25b8 ${name}: ${fab.board.shape.kind === 'auto' ? '' : `${fab.board.shape.text}, `}${fab.board.parts.length} parts${under ? ` (${under} on the bottom)` : ''}, ${fab.routing.routed}/${fab.routing.connections} connections routed, check ${fab.check.ok ? 'passed' : 'FAILED'}`);
  if (blocked) {
    refused += 1;
    ok(blocked === exporters.fabBlocked(checklist, 'gerber') && (fab.routing.unrouted.length > 0 || !fab.check.ok), `IPC-2581 is refused, with the reason the Gerbers are refused for: ${blocked.slice(0, 90)}${blocked.length > 90 ? '…' : ''}`);
    // A control for the advisory DFM run: built here although the Studio refuses it, the board with pads too close must be flagged.
    if (can.pcbc && !fab.check.ok) {
      const dir = path.join(out, name);
      fs.mkdirSync(dir);
      const file = path.join(dir, 'refused.xml');
      fs.writeFileSync(file, exporters.boardIpc2581(fab, name, REVISION, STAMP));
      const report = json(pcbc('dfm', 'check', '--pdk', 'standard', file));
      const hits = (report?.rules || []).filter((r) => r.status === 'fail');
      const said = hits.map((r) => `${r.id}, ${r.finding_count} finding${r.finding_count === 1 ? '' : 's'}, limit ${r.limit?.pdk_value}`).join('; ') || 'nothing';
      // Copper too close to copper is pcbc's to flag. Copper beyond the board edge is not: its edge rule measures how far
      // the edge is from copper and not which side of it the copper is on, so what it says of such a board is printed, not required.
      if (fab.check.violations.some((v) => v.kind === 'clearance')) ok(report?.verdict === 'fail' && hits.some((r) => /clearance/.test(r.id)), `built anyway, pcbc dfm (standard) flags it too: ${said}`);
      else note(`built anyway, pcbc dfm (standard) says ${report?.verdict}: it flags ${said}. The Studio's fault is ${fab.check.violations[0]?.text || 'an open connection'}`);
    }
    continue;
  }
  const xml = exporters.boardIpc2581(fab, name, REVISION, STAMP);
  const dir = path.join(out, name);
  fs.mkdirSync(dir);
  const file = path.join(dir, exporters.ipc2581Filename(name));
  fs.writeFileSync(file, xml);
  ok(exporters.fabBlocked(checklist, 'gerber') === null && xml === exporters.boardIpc2581(fabOf(make(), refs), name, REVISION, STAMP), `the Studio offers the file and builds the same ${xml.length} bytes twice`);
  if (can.xsd) { const v = xmllint(file); ok(v.ok, `xmllint: valid against ${XSD.file}${v.ok ? '' : `: ${v.text}`}`); }
  if (can.pcbc) {
    readByPcbc(file, fab, ok);
    const made = gerbersByPcbc(file, fab, dir, ok);
    dfm(name, file);
    exported.push({ name, fab, xml, dir, file, gerbers: made });
  } else exported.push({ name, fab, xml, dir, file, gerbers: false });
}

let py = { passed: 0, total: 0 };
if (can.gerbers) {
  py = readGerbers(exported.filter((b) => b.gerbers).map((b) => b.name), true);
  if (py.crashed) ok(false, 'the Python readers ran to the end');
}

// Mutations: on the board with a pour and vias, the one with turned parts, the one with part numbers, one with parts on the bottom,
// (its outline only) the one with rounded corners, and (the faults of inner layers only) three four-layer boards.
let caught = 0;
let tried = 0;
if (can.xsd && can.gerbers) {
  console.log('\n\u25b8 the file broken on purpose: each fault must be noticed');
  const mutants = [];
  // The board with rounded corners is broken in its outline only: its copper is another board's, broken above.
  const FOUR = ['fourCrossed', 'fourPlanes', 'fourByHand'];
  for (const base of exported.filter((b) => ['mixedPour', 'turned', 'sourced', 'smdBelow', 'shapedRound', ...FOUR].includes(b.name))) {
    for (const mutation of MUTATIONS) {
      if (base.name === 'shapedRound' && !mutation.outline) continue;
      if (FOUR.includes(base.name) !== !!mutation.inner) continue;
      const xml = mutation.apply(base.xml);
      if (!xml || xml === base.xml) continue;
      const name = `${base.name}-${mutation.key}`;
      const dir = path.join(out, name);
      fs.mkdirSync(dir);
      const file = path.join(dir, 'mutant.xml');
      fs.writeFileSync(file, xml);
      const fails = [];
      const say = (cond, label) => { if (!cond) fails.push(label); return !!cond; };
      const valid = xmllint(file);
      if (!valid.ok) fails.push(`xmllint: ${valid.text}`);
      let gerbers = false;
      if (valid.ok) {
        readByPcbc(file, base.fab, say);
        gerbers = gerbersByPcbc(file, base.fab, dir, say);
      }
      mutants.push({ name, base: base.name, mutation, valid: valid.ok, fails, gerbers });
    }
  }
  const read = readGerbers(mutants.filter((m) => m.gerbers).map((m) => m.name), false);
  for (const m of mutants) {
    const fails = [...m.fails, ...(read.by[m.name] || []).filter((r) => !r.ok).map((r) => r.label)];
    tried += 1;
    const good = fails.length > 0 && m.valid === m.mutation.schema;
    if (good) caught += 1;
    ok(good, `${m.base}, ${m.mutation.what}: ${m.valid ? 'still valid against the schema; ' : ''}${fails.length ? `noticed by ${fails.length} check${fails.length === 1 ? '' : 's'}, first: ${fails[0].slice(0, 150)}` : 'NOT NOTICED'}`);
    if (verbose) for (const f of fails.slice(1)) note(`also: ${f.slice(0, 150)}`);
  }
  ok(MUTATIONS.every((mu) => mutants.some((m) => m.mutation === mu)), `all ${MUTATIONS.length} kinds of fault were tried (${tried} broken files)`);
}

// ── summary ─────────────────────────────────────────────────────────────────────

if (DFM.length) {
  console.log('\npcbc dfm check on the files as exported, all boards (advisory)');
  for (const pdk of PDKS) {
    const rows = DFM.filter((d) => d.pdk === pdk);
    const kinds = new Map();
    for (const r of rows) for (const o of r.open) kinds.set(o, (kinds.get(o) || 0) + 1);
    console.log(`  ${pdk}: ${rows.filter((r) => r.verdict === 'pass').length} of ${rows.length} boards pass; ${rows.reduce((n, r) => n + r.errors, 0)} errors, ${rows.reduce((n, r) => n + r.warnings, 0)} warnings, `
      + `${rows.reduce((n, r) => n + r.rules_incomplete, 0)} rules not evaluated`);
    for (const [kind, n] of kinds) console.log(`      on ${n} board${n === 1 ? '' : 's'}: ${kind}`);
  }
}

const missing = [];
if (!can.xsd) missing.push(`the schema check (${xmllintBin ? xsd.why : 'xmllint is not installed'})`);
if (!can.pcbc) missing.push(`pcbc info, bom, cpl, assembly, gerber and dfm (${pcbcTool.why})`);
if (can.pcbc && !python) missing.push('the Gerbers pcbc makes, read back by gerbonara and shapely (no Python with them was found; see the top of this file)');
if (!(can.xsd && can.gerbers)) missing.push('the mutation check');
if (missing.length) {
  console.log('\nNOT CHECKED:');
  for (const m of missing) console.log(`  - ${m}`);
}

console.log(`\nP22 IPC-2581: ${exported.length} boards exported, ${refused} refused${tried ? `, ${caught} of ${tried} broken files noticed` : ''}`);
console.log(`P22 IPC-2581, Studio side${can.xsd ? ', schema' : ''}${can.pcbc ? ', pcbc readers' : ''}: ${total - failed}/${total}`);
if (can.gerbers) console.log(`P22 IPC-2581, Gerbers from pcbc, independent readers: ${py.passed}/${py.total}`);
console.log(`P22 IPC-2581${missing.length ? ' (incomplete, see NOT CHECKED)' : ''}: ${total - failed + py.passed}/${total + py.total}`);
if (keep) console.log(`Files kept in ${out}`); else fs.rmSync(out, { recursive: true, force: true });
process.exit(failed === 0 && py.passed === py.total ? 0 : 1);
