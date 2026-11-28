// P19 land patterns: every pad compared with the published footprint files.
//
//   node scripts/studio-p19-footprints-verify.mjs [--verbose] [--cache DIR]
//
// Downloads the footprint and symbol files the Studio's IC, module, sensor and
// buzzer patterns were taken from, reads pad number, position, size, shape and drill out of
// them with the small parser below, and compares every pad with the Studio's
// definition in studio/app/src/canvas/footprints.ts. Pin names are compared
// with the vendors' own pin tables the same way.
//
// Sources, fetched at run time and never stored in this repository (the
// libraries are CC-BY-SA):
//   KiCad footprint library  gitlab.com/kicad/libraries/kicad-footprints
//   KiCad symbol library     gitlab.com/kicad/libraries/kicad-symbols
//   Espressif KiCad library  github.com/espressif/kicad-libraries
//   Espressif board guide    github.com/espressif/esp-dev-kits (docs/en/esp32-devkitc/user_guide.rst)
//   Espressif board drawing  dl.espressif.com/dl/schematics/esp32_devkitc_v4_dimensions.dxf
//   SparkFun Eagle library   github.com/sparkfun/SparkFun-Eagle-Libraries (SparkFun-Boards.lbr)
//
// It needs the network. `npm test` does not run it. --cache DIR keeps the
// downloads in DIR and reuses them; --verbose prints a line for every pad.
//
// How a library pad becomes a Studio pad (the Studio has rectangles and
// circles only): a rect or roundrect keeps its width and height as a
// rectangle; a circle stays; an oval becomes the circle of its smaller extent.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const F = await import(path.join(ROOT, 'studio', 'app', 'src', 'canvas', 'footprints.ts'));

const args = process.argv.slice(2);
const verbose = args.includes('--verbose');
const cacheDir = args.includes('--cache') ? args[args.indexOf('--cache') + 1] : null;
if (cacheDir) fs.mkdirSync(cacheDir, { recursive: true });

const KICAD_FP = 'https://gitlab.com/kicad/libraries/kicad-footprints/-/raw/master/';
const KICAD_SYM = 'https://gitlab.com/kicad/libraries/kicad-symbols/-/raw/master/';
const ESPRESSIF = 'https://raw.githubusercontent.com/espressif/kicad-libraries/main/';
const ESPRESSIF_GUIDE = 'https://raw.githubusercontent.com/espressif/esp-dev-kits/master/docs/en/esp32-devkitc/user_guide.rst';
const ESPRESSIF_DXF = 'https://dl.espressif.com/dl/schematics/esp32_devkitc_v4_dimensions.dxf';
const SPARKFUN = 'https://raw.githubusercontent.com/sparkfun/SparkFun-Eagle-Libraries/main/SparkFun-Boards.lbr';
// Directory listings, to show a board is in neither library.
const KICAD_MODULE_LIST = 'https://gitlab.com/api/v4/projects/kicad%2Flibraries%2Fkicad-footprints/repository/tree?path=Module.pretty&per_page=100';
const ESPRESSIF_LIST = 'https://api.github.com/repos/espressif/kicad-libraries/contents/footprints/Espressif.pretty';

let total = 0;
let failed = 0;
const ok = (cond, label) => { total += 1; if (!cond) failed += 1; if (!cond || verbose) console.log((cond ? '  ✓ ' : '  ✗ ') + label); return !!cond; };
/** Many small checks under one printed line; each still counts. */
function group(label, checks) {
  const before = failed;
  const from = total;
  checks();
  console.log(`${failed === before ? '✓' : '✗'} ${label} (${total - from} ${total - from === 1 ? 'check' : 'checks'}${failed === before ? '' : `, ${failed - before} failed`})`);
}

async function download(url) {
  const file = cacheDir ? path.join(cacheDir, url.replace(/^https:\/\//, '').replace(/[^A-Za-z0-9.+-]/g, '_')) : null;
  if (file && fs.existsSync(file)) return fs.readFileSync(file, 'utf8');
  let last = '';
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(url, { redirect: 'follow' });
      if (res.ok) {
        const text = await res.text();
        if (file) fs.writeFileSync(file, text);
        return text;
      }
      last = `HTTP ${res.status}`;
    } catch (err) { last = String(err && err.message ? err.message : err); }
  }
  throw new Error(`could not download ${url}: ${last}`);
}

// ── S-expressions (KiCad footprint and symbol files) ──────────────────────────────────
// A list is an array; a quoted string is { s }; anything else is a bare token.
function parseSexpr(text) {
  let i = 0;
  const list = () => {
    const out = [];
    for (;;) {
      while (i < text.length && /\s/.test(text[i])) i += 1;
      if (i >= text.length) return out;
      const ch = text[i];
      if (ch === '(') { i += 1; out.push(list()); }
      else if (ch === ')') { i += 1; return out; }
      else if (ch === '"') {
        let s = '';
        i += 1;
        while (i < text.length && text[i] !== '"') { if (text[i] === '\\') i += 1; s += text[i]; i += 1; }
        i += 1;
        out.push({ s });
      } else {
        let s = '';
        while (i < text.length && !/[\s()]/.test(text[i])) { s += text[i]; i += 1; }
        out.push(s);
      }
    }
  };
  const top = list();
  if (!Array.isArray(top[0])) throw new Error('not an s-expression file');
  return top[0];
}
const str = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v.s : v);
const child = (node, key) => node.find((c) => Array.isArray(c) && c[0] === key);
const children = (node, key) => node.filter((c) => Array.isArray(c) && c[0] === key);

/** The copper pads of a .kicad_mod file, in the file's own frame (x right, y down). */
function kicadPads(tree) {
  const out = [];
  for (const pad of children(tree, 'pad')) {
    const num = str(pad[1]);
    if (num === '' || pad[2] === 'np_thru_hole') continue;       // mounting holes carry no number
    const at = child(pad, 'at');
    const size = child(pad, 'size');
    const drill = child(pad, 'drill');
    const turned = Math.abs(Number(at[3] || 0)) % 180 === 90;    // the pad's own rotation swaps its extents
    out.push({
      num, type: pad[2], shape: pad[3],
      x: Number(at[1]), y: Number(at[2]),
      w: Number(size[turned ? 2 : 1]), h: Number(size[turned ? 1 : 2]),
      drill: drill ? Number(drill[1] === 'oval' ? NaN : drill[1]) : 0,
    });
  }
  return out;
}

/** Every vertex drawn on a layer of a .kicad_mod file. */
function kicadPoints(tree, layer) {
  const pts = [];
  const add = (p) => { if (p) pts.push([Number(p[1]), Number(p[2])]); };
  for (const node of tree) {
    if (!Array.isArray(node) || !/^fp_(line|rect|arc|poly|circle)$/.test(node[0])) continue;
    if (str((child(node, 'layer') || [])[1]) !== layer) continue;
    if (node[0] === 'fp_circle') {
      const c = child(node, 'center');
      const e = child(node, 'end');
      const r = Math.hypot(Number(e[1]) - Number(c[1]), Number(e[2]) - Number(c[2]));
      for (const [dx, dy] of [[r, 0], [-r, 0], [0, r], [0, -r]]) pts.push([Number(c[1]) + dx, Number(c[2]) + dy]);
      continue;
    }
    if (node[0] === 'fp_poly') { for (const p of children(child(node, 'pts'), 'xy')) add(p); continue; }
    add(child(node, 'start'));
    add(child(node, 'mid'));
    add(child(node, 'end'));
    if (node[0] === 'fp_rect') {
      const s = child(node, 'start');
      const e = child(node, 'end');
      pts.push([Number(s[1]), Number(e[2])], [Number(e[1]), Number(s[2])]);
    }
  }
  return pts;
}

/** A library pad, and a library vertex, turned a quarter (never mirrored): a column of pads becomes a row. */
const quarterPad = (k) => ({ ...k, x: k.y, y: -k.x, w: k.h, h: k.w });
const quarterPoint = ([x, y]) => [y, -x];

/** Pin number → name of one symbol in a .kicad_sym file, following `extends`. */
function kicadPins(tree, name, seen = new Set()) {
  const sym = children(tree, 'symbol').find((s) => str(s[1]) === name);
  if (!sym || seen.has(name)) return {};
  seen.add(name);
  const out = {};
  const walk = (node) => {
    for (const c of node) {
      if (!Array.isArray(c)) continue;
      if (c[0] === 'pin') out[str(child(c, 'number')[1])] = str(child(c, 'name')[1]);
      else walk(c);
    }
  };
  walk(sym);
  const base = child(sym, 'extends');
  return Object.keys(out).length || !base ? out : kicadPins(tree, str(base[1]), seen);
}

// ── Geometry of the Studio's two pad shapes ────────────────────────────────────────────
function padGap(a, b) {
  const dx = Math.abs(a.x - b.x);
  const dy = Math.abs(a.y - b.y);
  if (a.shape === 'circle' && b.shape === 'circle') return Math.hypot(dx, dy) - a.w / 2 - b.w / 2;
  if (a.shape === 'rect' && b.shape === 'rect') return Math.hypot(Math.max(0, dx - a.w / 2 - b.w / 2), Math.max(0, dy - a.h / 2 - b.h / 2));
  const [r, c] = a.shape === 'rect' ? [a, b] : [b, a];
  return Math.hypot(Math.max(0, dx - r.w / 2), Math.max(0, dy - r.h / 2)) - c.w / 2;
}
function minGap(pads) {
  let best = Infinity;
  for (let i = 0; i < pads.length; i++) for (let j = i + 1; j < pads.length; j++) best = Math.min(best, padGap(pads[i], pads[j]));
  return best;
}
const mm = (v) => String(Math.round(v * 1000) / 1000);
const close = (a, b, tol) => Math.abs(a - b) <= tol;

/** What a library pad is in the Studio's shapes. */
function asStudioPad(k) {
  if (k.shape === 'rect' || k.shape === 'roundrect') return { shape: 'rect', w: k.w, h: k.h };
  if (k.shape === 'circle') return { shape: 'circle', w: k.w, h: k.w };
  if (k.shape === 'oval') return { shape: 'circle', w: Math.min(k.w, k.h), h: Math.min(k.w, k.h) };
  return { shape: `unsupported ${k.shape}`, w: k.w, h: k.h };
}

/**
 * Every pad of a Studio footprint against a library file. The two frames may
 * differ by a shift (the Studio centres its patterns), found from pad 1, and
 * for one pattern by a top-to-bottom mirror, which the caller names.
 * `padsFrom` takes pad shape, size and drill from another library pad instead.
 */
function comparePads(fp, kpads, { tol = 1e-6, mirror = false, padsFrom = null } = {}) {
  let n = 0;
  const check = (cond, label) => { n += 1; ok(cond, label); };
  const flip = (y) => (mirror ? -y : y);
  check(fp.pads.length === kpads.length, `${fp.id}: ${fp.pads.length} pads, the library has ${kpads.length}`);
  const k1 = kpads.find((p) => p.num === '1');
  const s1 = fp.pads.find((p) => p.num === '1');
  if (!k1 || !s1) { check(false, `${fp.id}: pad 1 is missing`); return n; }
  for (const k of kpads) {
    const s = fp.pads.find((p) => p.num === k.num);
    if (!s) { check(false, `${fp.id} pad ${k.num}: not in the Studio's pattern`); continue; }
    const want = padsFrom ? asStudioPad(k.num === '1' ? padsFrom.first : padsFrom.rest) : asStudioPad(k);
    const drill = padsFrom ? padsFrom.rest.drill : k.drill;
    const ex = (k.x - k1.x);
    const ey = flip(k.y) - flip(k1.y);
    const at = close(s.x - s1.x, ex, tol) && close(s.y - s1.y, ey, tol);
    const shape = s.shape === want.shape && close(s.w, want.w, 1e-9) && close(s.h, want.h, 1e-9);
    const hole = close(s.drill, drill, 1e-9) && (fp.mount === 'smd') === (k.type === 'smd');
    // No Studio pad reaches past the library pad's own width and height.
    const inside = s.w <= k.w + 1e-9 && s.h <= k.h + 1e-9;
    check(at && shape && hole && (padsFrom || inside),
      `${fp.id} pad ${k.num}: ${s.shape} ${mm(s.w)}×${mm(s.h)} drill ${mm(s.drill)} at ${mm(s.x - s1.x)}, ${mm(s.y - s1.y)} from pad 1`
      + ` | library ${k.shape} ${mm(k.w)}×${mm(k.h)} drill ${mm(drill)} at ${mm(ex)}, ${mm(ey)}${at ? '' : ' POSITION'}${shape ? '' : ' SHAPE'}${hole ? '' : ' DRILL'}${padsFrom || inside ? '' : ' LARGER'}`);
  }
  return n;
}

/** The body envelope against the library's fabrication outline (F.Fab). */
function compareBody(fp, tree, kpads, { turn = false } = {}) {
  const pts = turn ? kicadPoints(tree, 'F.Fab').map(quarterPoint) : kicadPoints(tree, 'F.Fab');
  const k1 = kpads.find((p) => p.num === '1');
  const s1 = fp.pads.find((p) => p.num === '1');
  // Library vertex → Studio frame.
  const local = pts.map(([x, y]) => [x - k1.x + s1.x, y - k1.y + s1.y]);
  if (fp.body.round) {
    const far = Math.max(...local.map(([x, y]) => Math.hypot(x, y)));
    return ok(close(far, fp.body.w / 2, 0.011), `${fp.id} body: a cylinder ${mm(fp.body.w)} mm across; the library outline reaches ${mm(far)} mm from its centre`);
  }
  const xs = local.map((p) => p[0]);
  const ys = local.map((p) => p[1]);
  const box = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
  const want = [-fp.body.w / 2, -fp.body.h / 2, fp.body.w / 2, fp.body.h / 2];
  return ok(box.every((v, i) => close(v, want[i], 0.011)), `${fp.id} body: ${mm(fp.body.w)} × ${mm(fp.body.h)} mm; the library outline is ${mm(box[2] - box[0])} × ${mm(box[3] - box[1])} mm about ${mm((box[0] + box[2]) / 2)}, ${mm((box[1] + box[3]) / 2)}`);
}

function compareGap(fp, kpads) {
  const studio = minGap(fp.pads);
  const library = minGap(kpads.map((k) => ({ x: k.x, y: k.y, shape: 'rect', w: k.w, h: k.h })));
  return ok(studio >= library - 1e-9 && studio >= 0.2, `${fp.id}: smallest gap between two pads ${mm(studio)} mm (library pad extents ${mm(library)} mm; the router's clearance is 0.2 mm)`);
}

// ── IC packages ─────────────────────────────────────────────────────────────

const packages = [
  ...F.DIP_NARROW.map((n) => [F.dipFootprint(n, false), `Package_DIP.pretty/DIP-${n}_W7.62mm.kicad_mod`]),
  ...F.DIP_WIDE.map((n) => [F.dipFootprint(n, true), `Package_DIP.pretty/DIP-${n}_W15.24mm.kicad_mod`]),
  ...F.SOIC_PINS.map((n) => { const fp = F.soicFootprint(n); return [fp, `Package_SO.pretty/${fp.id}.kicad_mod`]; }),
  ...F.SOT23_PINS.map((n) => { const fp = F.sot23Footprint(n); return [fp, `Package_TO_SOT_SMD.pretty/${fp.id}.kicad_mod`]; }),
  [F.TO220(), 'Package_TO_SOT_THT.pretty/TO-220-3_Vertical.kicad_mod'],
  [F.TO92(), 'Package_TO_SOT_THT.pretty/TO-92_Inline_Wide.kicad_mod'],
];

console.log('▸ IC packages against the KiCad footprint library');
for (const [fp, file] of packages) {
  const tree = parseSexpr(await download(KICAD_FP + file));
  const kpads = kicadPads(tree);
  group(`${fp.id}: ${fp.pads.length} pads, body and pad gap as ${file}`, () => {
    const n = comparePads(fp, kpads);
    ok(str(tree[1]) === fp.id, `${fp.id}: the library file is named ${str(tree[1])}`);
    compareBody(fp, tree, kpads);
    compareGap(fp, kpads);
    return n + 3;
  });
}

// ── Pin names ────────────────────────────────────────────────────────────────

/** The names a source gives one pin: "SDA/A4" → SDA, A4; "~{RESET}" → RESET; "+5V" → 5V. */
const tokens = (name) => String(name).toUpperCase().split(/[/,]/).map((t) => t.trim().replace(/^~\{(.*)\}$/, '$1').replace(/^[+~]/, '')).filter(Boolean);

/**
 * The Studio's pinout against a source's pin table (pad number → names).
 * Each pad must carry a name the source gives that pad, and no name the
 * source gives only to other pads.
 */
function comparePins(label, pinout, source) {
  let n = 0;
  const everywhere = new Map();          // name → the pads the source puts it on
  for (const [pad, names] of Object.entries(source)) for (const t of names) everywhere.set(t, [...(everywhere.get(t) || []), pad]);
  const pads = new Set([...Object.keys(pinout), ...Object.keys(source)]);
  for (const pad of [...pads].sort((a, b) => Number(a) - Number(b))) {
    const mine = pinout[pad] || [];
    const theirs = source[pad] || [];
    const shared = mine.filter((name) => theirs.includes(name));
    const stray = mine.filter((name) => everywhere.has(name) && !theirs.includes(name));
    n += 1;
    ok(shared.length > 0 && stray.length === 0, `${label} pad ${pad}: ${mine.join(', ') || 'no name'} | source ${theirs.join(', ') || 'no such pad'}${stray.length ? ` | ${stray.join(', ')} belongs to pad ${stray.map((s) => everywhere.get(s).join('/')).join(', ')}` : ''}`);
  }
  return n;
}

// ── Arduino Uno R3 ───────────────────────────────────────────────────────────

console.log('\n▸ Arduino Uno R3 shield headers');
{
  const fp = F.ARDUINO_UNO_R3_SHIELD();
  const kpads = kicadPads(parseSexpr(await download(`${KICAD_FP}Module.pretty/Arduino_UNO_R3.kicad_mod`)));
  // KiCad's file is the Uno seen from its underside, so a shield is its mirror
  // image. It also rounds the offset header to 0.01 mm (13.72 for 13.716).
  group('32 pads as KiCad Module:Arduino_UNO_R3 mirrored top to bottom, within 0.005 mm', () => comparePads(fp, kpads, { tol: 0.005, mirror: true }));
  group('the unmirrored KiCad pattern does not fit (it is the view from under the Uno)', () => {
    const k1 = kpads.find((p) => p.num === '1');
    const s1 = fp.pads.find((p) => p.num === '1');
    const off = kpads.filter((k) => { const s = fp.pads.find((p) => p.num === k.num); return !close(s.y - s1.y, k.y - k1.y, 0.005); }).length;
    ok(off === 18, `${off} of 32 pads (the two digital headers) are on the other side of the board in the unmirrored file`);
    return 1;
  });

  // SparkFun's shield footprint is drawn for a shield, seen from above, in
  // exact inch-based millimetres. Eagle's y axis points up; the Studio's down.
  const lbr = await download(SPARKFUN);
  const pkg = (/<package name="UNO_R3_SHIELD">([\s\S]*?)<\/package>/.exec(lbr) || [])[1] || '';
  const sf = [...pkg.matchAll(/<pad name="([^"]+)" x="([-\d.]+)" y="([-\d.]+)"/g)].map((m) => ({ name: m[1], x: Number(m[2]), y: -Number(m[3]) }));
  const rename = { RES: 'RESET' };
  const grounds = Object.keys(F.UNO_R3_PINS).filter((pad) => F.UNO_R3_PINS[pad][0] === 'GND');
  const padOf = (name) => {
    const g = /^GND@(\d)$/.exec(name);
    if (g) return grounds[Number(g[1])];
    const key = (rename[name] || name).toUpperCase();
    return Object.keys(F.UNO_R3_PINS).find((pad) => F.UNO_R3_PINS[pad].includes(key));
  };
  group('32 pads by pin name as SparkFun UNO_R3_SHIELD (a top view), turned but never mirrored, within 0.000001 mm', () => {
    let n = 1;
    ok(sf.length === 32, `SparkFun's footprint has ${sf.length} pads`);
    const at = (name) => sf.find((p) => p.name === name);
    const studio = (pad) => fp.pads.find((p) => p.num === pad);
    // The quarter turn between the two drawings, from the NC → A5 direction.
    const a = at('NC');
    const b = at('A5');
    const sa = studio(padOf('NC'));
    const sb = studio(padOf('A5'));
    const turn = Math.atan2(sb.y - sa.y, sb.x - sa.x) - Math.atan2(b.y - a.y, b.x - a.x);
    const cos = Math.round(Math.cos(turn));
    const sin = Math.round(Math.sin(turn));
    for (const p of sf) {
      const s = studio(padOf(p.name));
      const dx = p.x - a.x;
      const dy = p.y - a.y;
      const ex = cos * dx - sin * dy;
      const ey = sin * dx + cos * dy;
      n += 1;
      ok(!!s && close(s.x - sa.x, ex, 1e-6) && close(s.y - sa.y, ey, 1e-6), `${p.name} is pad ${s ? s.num : '?'} at ${s ? `${mm(s.x - sa.x)}, ${mm(s.y - sa.y)}` : '?'} from NC | SparkFun ${mm(ex)}, ${mm(ey)}`);
    }
    return n;
  });

  const sym = kicadPins(parseSexpr(await download(`${KICAD_SYM}MCU_Module.kicad_symdir/Arduino_UNO_R3.kicad_sym`)), 'Arduino_UNO_R3');
  group('pin names as the KiCad symbol MCU_Module:Arduino_UNO_R3', () => comparePins('Uno R3', F.UNO_R3_PINS, Object.fromEntries(Object.entries(sym).map(([pad, name]) => [pad, tokens(name)]))));
  group('every pad is in one header row; no body', () => {
    ok(fp.body.w === 0 && fp.rows.length === 4 && fp.pads.every((p) => fp.rows.filter((r) => Math.abs(p.x - r.x) <= r.w / 2 && Math.abs(p.y - r.y) <= r.h / 2).length === 1), 'four rows hold the 32 pads');
    ok(minGap(fp.pads) >= 0.2, `smallest gap between two pads ${mm(minGap(fp.pads))} mm`);
    return 2;
  });
}

// ── Arduino Nano ─────────────────────────────────────────────────────────────

console.log('\n▸ Arduino Nano');
{
  const fp = F.ARDUINO_NANO();
  const kpads = kicadPads(parseSexpr(await download(`${KICAD_FP}Module.pretty/Arduino_Nano.kicad_mod`)));
  group('30 pads as KiCad Module:Arduino_Nano', () => comparePads(fp, kpads));
  const dir = `${KICAD_SYM}MCU_Module.kicad_symdir/`;
  const v3 = parseSexpr(await download(`${dir}Arduino_Nano_v3.x.kicad_sym`));
  const base = str((child(children(v3, 'symbol').find((s) => str(s[1]) === 'Arduino_Nano_v3.x'), 'extends') || [])[1]) || 'Arduino_Nano_v3.x';
  const sym = kicadPins(parseSexpr(await download(`${dir}${base}.kicad_sym`)), base);
  group(`pin names as the KiCad symbol MCU_Module:Arduino_Nano_v3.x (its pins are those of ${base})`, () => comparePins('Nano', F.NANO_PINS, Object.fromEntries(Object.entries(sym).map(([pad, name]) => [pad, tokens(name)]))));
  group('every pad is in one header row; no body', () => {
    ok(fp.body.w === 0 && fp.rows.length === 2 && fp.pads.every((p) => fp.rows.filter((r) => Math.abs(p.x - r.x) <= r.w / 2 && Math.abs(p.y - r.y) <= r.h / 2).length === 1), 'two rows hold the 30 pads');
    ok(minGap(fp.pads) >= 0.2, `smallest gap between two pads ${mm(minGap(fp.pads))} mm`);
    return 2;
  });
}

// ── Espressif ESP32-DevKitC V4 ───────────────────────────────────────────────

console.log('\n▸ Espressif ESP32-DevKitC V4');
{
  const fp = F.ESP32_DEVKITC_V4();
  const kpads = kicadPads(parseSexpr(await download(`${ESPRESSIF}footprints/Espressif.pretty/ESP32-DevKitC.kicad_mod`)));
  const header = kicadPads(parseSexpr(await download(`${KICAD_FP}Connector_PinHeader_2.54mm.pretty/PinHeader_1x19_P2.54mm_Vertical.kicad_mod`)));
  // Espressif's file puts two pads 0.004 mm off the 2.54 mm grid, and its pads
  // are 2.0 × 1.2 mm ovals drilled 0.8 mm. The Studio keeps the positions and
  // uses the pads of the 2.54 mm pin-header pattern.
  group('38 pad positions as Espressif.pretty/ESP32-DevKitC within 0.005 mm; pads as KiCad PinHeader_1x19_P2.54mm_Vertical', () => comparePads(fp, kpads, { tol: 0.005, padsFrom: { first: header[0], rest: header[1] } }));
  group('Espressif’s own pads are not used', () => {
    ok(kpads.every((k) => k.shape === (k.num === '1' ? 'rect' : 'oval') && k.w === 2 && k.h === 1.2 && k.drill === 0.8), 'the library file has 2.0 × 1.2 mm pads drilled 0.8 mm; the Studio drills 1.0 mm for header pins');
    return 1;
  });

  const sym = kicadPins(parseSexpr(await download(`${ESPRESSIF}symbols/Espressif.kicad_sym`)), 'ESP32-DevKitC');
  // The board guide's two header tables: pad 1–19 are J2 pin 1–19, pad 38–20 are J3 pin 1–19.
  const guide = await download(ESPRESSIF_GUIDE);
  const table = (title) => {
    const start = guide.indexOf(`\n${title}\n`);
    const next = guide.indexOf('\nJ3\n', start + 1);
    const end = guide.indexOf('\n.. [1]', start);
    const part = guide.slice(start, title === 'J2' && next > start ? next : end > start ? end : undefined);
    return [...part.matchAll(/\* - (\d+)\n\s+- (\S+)\n\s+- \S+\n\s+- ([^\n]*)/g)].map((m) => ({ no: Number(m[1]), names: tokens(`${m[2]},${m[3].replace(/\[\d+\]_/g, '')}`) }));
  };
  const j2 = table('J2');
  const j3 = table('J3');
  const doc = {};
  for (const row of j2) doc[String(row.no)] = row.names;
  for (const row of j3) doc[String(39 - row.no)] = row.names;
  group('the guide is for this board and lists 19 pins on each header', () => {
    ok(/^ESP32-DevKitC V4\n=+/.test(guide), 'the user guide is titled ESP32-DevKitC V4');
    ok(j2.length === 19 && j3.length === 19, `J2 has ${j2.length} rows, J3 has ${j3.length}`);
    return 2;
  });
  group('pin names as the ESP32-DevKitC symbol of Espressif’s KiCad library', () => comparePins('DevKitC V4 (symbol)', F.DEVKITC_V4_PINS, Object.fromEntries(Object.entries(sym).map(([pad, name]) => [pad, tokens(name)]))));
  group('pin names as the J2 and J3 tables of Espressif’s ESP32-DevKitC V4 user guide', () => comparePins('DevKitC V4 (guide)', F.DEVKITC_V4_PINS, doc));

  // The dimension drawing is a DXF: its DIMENSION entities carry the measured
  // value in group 42. On the drawing 25.40 is the distance between the two
  // pin rows and 2.54 the pin pitch.
  const dxf = (await download(ESPRESSIF_DXF)).split(/\r?\n/);
  const dims = [];
  let inDim = false;
  for (let i = 0; i + 1 < dxf.length; i += 2) {
    const code = dxf[i].trim();
    const value = dxf[i + 1].trim();
    if (code === '0') inDim = value === 'DIMENSION';
    else if (inDim && code === '42') dims.push(Number(value));
  }
  group('row spacing and pitch as Espressif’s dimension drawing', () => {
    const rows = fp.pads.find((p) => p.num === '38').x - fp.pads.find((p) => p.num === '1').x;
    const pitch = fp.pads.find((p) => p.num === '2').y - fp.pads.find((p) => p.num === '1').y;
    ok(dims.some((d) => close(d, rows, 1e-6)), `rows ${mm(rows)} mm apart; the drawing dimensions ${dims.map(mm).join(', ')} mm`);
    ok(dims.some((d) => close(d, pitch, 1e-6)), `pitch ${mm(pitch)} mm is dimensioned on the drawing`);
    return 2;
  });
  group('every pad is in one header row; no body', () => {
    ok(fp.body.w === 0 && fp.rows.length === 2 && fp.pads.every((p) => fp.rows.filter((r) => Math.abs(p.x - r.x) <= r.w / 2 && Math.abs(p.y - r.y) <= r.h / 2).length === 1), 'two rows hold the 38 pads');
    ok(minGap(fp.pads) >= 0.2, `smallest gap between two pads ${mm(minGap(fp.pads))} mm`);
    return 2;
  });
}

// ── DHT11, DHT22 and the buzzer ──────────────────────────────────────────────

console.log('\n▸ DHT11, DHT22 (AM2302) and the 12 mm buzzer against the KiCad libraries');
{
  const named = (label, pinout, sym, pads) => {
    for (const pad of pads) ok(pinout[pad].includes(tokens(sym[pad])[0] || sym[pad]), `${label} pad ${pad}: ${pinout[pad].join(', ')} | symbol ${sym[pad]}`);
    return pads.length;
  };

  // The library draws the DHT11's four pins as a column; the Studio as a row, pad 1 at the left.
  const dht11 = F.DHT11();
  const tree11 = parseSexpr(await download(`${KICAD_FP}Sensor.pretty/${dht11.id}.kicad_mod`));
  const pads11 = kicadPads(tree11).map(quarterPad);
  group(`${dht11.id}: 4 pads, body and pad gap as Sensor.pretty/${dht11.id} turned a quarter`, () => {
    const n = comparePads(dht11, pads11);
    ok(str(tree11[1]) === dht11.id, `${dht11.id}: the library file is named ${str(tree11[1])}`);
    compareBody(dht11, tree11, pads11, { turn: true });
    compareGap(dht11, pads11);
    return n + 3;
  });
  const sym11 = kicadPins(parseSexpr(await download(`${KICAD_SYM}Sensor.kicad_symdir/DHT11.kicad_sym`)), 'DHT11');
  group('DHT11 pin names as the KiCad symbol Sensor:DHT11 (1 VDD, 2 DATA, 3 NC, 4 GND)', () => comparePins('DHT11', F.DHT_PINS, Object.fromEntries(Object.entries(sym11).map(([pad, name]) => [pad, tokens(name)]))));

  const dht22 = F.AM2302();
  const tree22 = parseSexpr(await download(`${KICAD_FP}Sensor.pretty/${dht22.id}.kicad_mod`));
  const pads22 = kicadPads(tree22);
  group(`${dht22.id}: 4 pads, body and pad gap as Sensor.pretty/${dht22.id}`, () => {
    const n = comparePads(dht22, pads22);
    ok(str(tree22[1]) === dht22.id, `${dht22.id}: the library file is named ${str(tree22[1])}`);
    compareBody(dht22, tree22, pads22);
    compareGap(dht22, pads22);
    return n + 3;
  });
  // Aosong's data sheet calls pin 3 NULL (not connected); the KiCad symbol
  // ties it to GND. The Studio gives it a pad and no net unless the design
  // wires it, which is right for both.
  const sym22 = kicadPins(parseSexpr(await download(`${KICAD_SYM}Sensor.kicad_symdir/AM2302.kicad_sym`)), 'AM2302');
  group('DHT22 pin names as the KiCad symbol Sensor:AM2302 (1 VDD, 2 SDA, 4 GND); pin 3 carries no supply or signal name', () => {
    const n = named('DHT22', F.DHT_PINS, sym22, ['1', '2', '4']);
    ok(Object.keys(sym22).length === 4 && !F.DHT_PINS[3].some((name) => ['VDD', 'VCC', 'DATA', 'SDA', 'GND'].includes(name)), `DHT22 pad 3: ${F.DHT_PINS[3].join(', ')} | symbol ${sym22[3]}`);
    return n + 1;
  });
  group('the catalog names both sensors by part number and both patterns by library name', () => {
    ok(F.moduleNamed('TO-92', 'DHT11')?.fp().id === dht11.id && F.moduleNamed(dht11.id)?.fp().id === dht11.id, 'DHT11');
    ok(F.moduleNamed('TO-92', 'DHT22/AM2302')?.fp().id === dht22.id && F.moduleNamed(dht22.id)?.fp().id === dht22.id, 'DHT22/AM2302');
    return 2;
  });

  const buzzer = F.BUZZER_12MM();
  const treeB = parseSexpr(await download(`${KICAD_FP}Buzzer_Beeper.pretty/${buzzer.id}.kicad_mod`));
  const padsB = kicadPads(treeB);
  group(`${buzzer.id}: 2 pads, body and pad gap as Buzzer_Beeper.pretty/${buzzer.id}`, () => {
    const n = comparePads(buzzer, padsB);
    ok(str(treeB[1]) === buzzer.id, `${buzzer.id}: the library file is named ${str(treeB[1])}`);
    compareBody(buzzer, treeB, padsB);
    compareGap(buzzer, padsB);
    return n + 3;
  });
  const symB = kicadPins(parseSexpr(await download(`${KICAD_SYM}Device.kicad_symdir/Buzzer.kicad_sym`)), 'Buzzer');
  group('buzzer polarity: the library prints “+” beside pad 1 and the KiCad symbol Device:Buzzer names pin 1 “+”', () => {
    const plus = children(treeB, 'fp_text').filter((t) => str(t[2]) === '+' && str((child(t, 'layer') || [])[1]) === 'F.SilkS').map((t) => child(t, 'at'));
    const k1 = padsB.find((k) => k.num === '1');
    const k2 = padsB.find((k) => k.num === '2');
    const far = (at, k) => Math.hypot(Number(at[1]) - k.x, Number(at[2]) - k.y);
    ok(plus.length === 1 && far(plus[0], k1) < far(plus[0], k2) / 2, `the silkscreen “+” is ${plus.length === 1 ? `${mm(far(plus[0], k1))} mm from pad 1 and ${mm(far(plus[0], k2))} mm from pad 2` : 'missing'}`);
    ok(symB[1] === '+' && symB[2] === '-', `symbol pins: 1 “${symB[1]}”, 2 “${symB[2]}”`);
    ok(F.BUZZER_PINS[1].includes('+') && F.BUZZER_PINS[1].includes('POSITIVE') && F.BUZZER_PINS[2].includes('-') && F.BUZZER_PINS[2].includes('NEGATIVE'), `the Studio: pad 1 ${F.BUZZER_PINS[1].join(', ')}; pad 2 ${F.BUZZER_PINS[2].join(', ')}`);
    return 3;
  });
  // Why the catalog's “BZ-12MM” buzzer keeps the stand-in header: 12 mm does not fix the pin spacing.
  const tdk = kicadPads(parseSexpr(await download(`${KICAD_FP}Buzzer_Beeper.pretty/Buzzer_TDK_PS1240P02BT_D12.2mm_H6.5mm.kicad_mod`)));
  group('a 12 mm buzzer is also made with pins 5.0 mm apart, so a diameter alone names no pattern', () => {
    const pitch = (pads) => Math.hypot(pads[1].x - pads[0].x, pads[1].y - pads[0].y);
    ok(close(pitch(padsB), 7.6, 1e-9) && close(pitch(tdk), 5.0, 1e-9), `Buzzer_12x9.5RM7.6 pins ${mm(pitch(padsB))} mm apart; Buzzer_TDK_PS1240P02BT_D12.2mm_H6.5mm ${mm(pitch(tdk))} mm`);
    ok(F.moduleNamed('BZ-12MM', 'BZ-12MM') === null, 'the Studio does not pick a pattern for “BZ-12MM”');
    return 2;
  });
}

// ── Catalog names for patterns the Studio already had ────────────────────────

console.log('\n▸ The catalog\'s LED-5MM and BTN-6MM against the KiCad footprint library');
{
  const pick = (type, name, footprint, pins) => F.footprintFor({ id: 'x', type, name, footprint, x: 0, y: 0 }, pins).fp;
  const led = pick('led', 'LED', 'LED-5MM', ['Anode', 'Cathode']);
  const kled = kicadPads(parseSexpr(await download(`${KICAD_FP}LED_THT.pretty/LED_D5.0mm.kicad_mod`)));
  group('LED-5MM is LED_D5.0mm: 2 pads as LED_THT.pretty/LED_D5.0mm', () => {
    ok(led.id === 'LED_D5.0mm', `the Studio picks ${led.id}`);
    return 1 + comparePads(led, kled);
  });
  // The library numbers the switch's four pins 1, 1, 2, 2: each pair across
  // the 6.5 mm span is one terminal. The Studio numbers them 1 and 3, 2 and 4,
  // and draws pad 1 square to mark it; the library's four are round.
  const sw = pick('generic', 'Push Button', 'BTN-6MM', ['Pin1', 'Pin2', 'Pin3', 'Pin4']);
  const ksw = kicadPads(parseSexpr(await download(`${KICAD_FP}Button_Switch_THT.pretty/SW_PUSH_6mm.kicad_mod`)));
  group('BTN-6MM is SW_PUSH_6mm: 4 pads at the library\'s positions, pins 1 and 3 on one terminal, 2 and 4 on the other', () => {
    ok(sw.id === 'SW_PUSH_6mm' && sw.pads.length === 4 && ksw.length === 4, `the Studio picks ${sw.id} with ${sw.pads.length} pads; the library has ${ksw.length}`);
    const cx = (Math.min(...ksw.map((k) => k.x)) + Math.max(...ksw.map((k) => k.x))) / 2;
    const cy = (Math.min(...ksw.map((k) => k.y)) + Math.max(...ksw.map((k) => k.y))) / 2;
    for (const s of sw.pads) {
      const k = ksw.find((q) => close(q.x - cx, s.x, 1e-9) && close(q.y - cy, s.y, 1e-9));
      const terminal = k && k.num === (s.num === '1' || s.num === '3' ? '1' : '2');
      ok(!!k && terminal && close(s.w, k.w, 1e-9) && close(s.h, k.h, 1e-9) && close(s.drill, k.drill, 1e-9),
        `SW_PUSH_6mm pad ${s.num}: ${s.shape} ${mm(s.w)} drill ${mm(s.drill)} at ${mm(s.x)}, ${mm(s.y)} | library ${k ? `pad ${k.num} ${k.shape} ${mm(k.w)} drill ${mm(k.drill)}` : 'has no pad there'}`);
    }
    return 5;
  });
}

// ── The catalog's ESP32-DEVKIT-V1 ────────────────────────────────────────────

console.log('\n▸ ESP32-DEVKIT-V1 (the catalog\'s ESP32 board)');
{
  const kicad = JSON.parse(await download(KICAD_MODULE_LIST)).map((f) => f.name);
  const espressif = JSON.parse(await download(ESPRESSIF_LIST)).map((f) => f.name);
  const isIt = (name) => /devkit[-_ ]?v1|doit/i.test(name);
  group('neither library has a footprint for it, so the Studio keeps the stand-in header', () => {
    ok(kicad.includes('Arduino_UNO_R3.kicad_mod') && !kicad.some(isIt), `KiCad Module.pretty: ${kicad.length} files, none for ESP32-DEVKIT-V1`);
    ok(espressif.includes('ESP32-DevKitC.kicad_mod') && !espressif.some(isIt), `Espressif.pretty: ${espressif.length} files, none for ESP32-DEVKIT-V1`);
    const choice = F.footprintFor({ id: 'x', type: 'module', name: 'ESP32 Dev Board', footprint: 'DIP-38', partNumber: 'ESP32-DEVKIT-V1', x: 0, y: 0 }, ['GPIO4', 'GND']);
    ok(choice.fp.generic && /not in the KiCad or Espressif footprint libraries/.test(choice.reason), `the Studio: ${choice.fp.id}, “${choice.reason}”`);
    return 3;
  });
}

console.log('\nNot checked here: which way up the Nano and DevKitC patterns are (both are the');
console.log('library\'s top view; read against Arduino\'s and Espressif\'s pinout diagrams by eye),');
console.log('body heights, any pinout of an IC (IC pins are placed by number only), and Aosong\'s');
console.log('data sheets for the DHT11 and DHT22, which are PDFs: their pin tables (1 VDD, 2 DATA,');
console.log('3 not connected, 4 GND) were read by eye and agree with the KiCad symbols checked above.');
console.log(`\nP19 land patterns against their published sources: ${total - failed}/${total}`);
process.exit(failed === 0 ? 0 : 1);
