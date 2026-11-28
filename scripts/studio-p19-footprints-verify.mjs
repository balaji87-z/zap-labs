// P19 and P23 land patterns: every pad compared with the published footprint files.
//
//   node scripts/studio-p19-footprints-verify.mjs [--verbose] [--cache DIR]
//
// Downloads the footprint and symbol files the Studio's IC, module, sensor and
// buzzer patterns were taken from, reads pad number, position, size, shape and drill out of
// them with the small parser below, and compares every pad with the Studio's
// definition in studio/app/src/canvas/footprints.ts. Pin names are compared
// with the vendors' own pin tables the same way.
//
// P23 adds the fine-pitch packages (every TQFP, LQFP, QFN, TSSOP, SSOP and MSOP
// file the Studio has, corner radius included, and every file of those
// families and pin counts it leaves out, with the reason), and the boards
// named by their maker: the 30-pin DOIT ESP32 board against two footprints
// drawn independently of each other, Adafruit's BMP280 and 1.3 inch OLED
// boards against Adafruit's own board files, EastRising's OLED module.
//
// Sources, fetched at run time and never stored in this repository (the
// libraries are CC-BY-SA):
//   KiCad footprint library  gitlab.com/kicad/libraries/kicad-footprints
//   KiCad symbol library     gitlab.com/kicad/libraries/kicad-symbols
//   Espressif KiCad library  github.com/espressif/kicad-libraries
//   Espressif board guide    github.com/espressif/esp-dev-kits (docs/en/esp32-devkitc/user_guide.rst)
//   Espressif board drawing  dl.espressif.com/dl/schematics/esp32_devkitc_v4_dimensions.dxf
//   SparkFun Eagle library   github.com/sparkfun/SparkFun-Eagle-Libraries (SparkFun-Boards.lbr)
//   Adafruit board files     github.com/adafruit/Adafruit-BMP280-Breakout-PCB,
//                            github.com/adafruit/Adafruit-1.3inch-128x64-Mono-OLED-PCB
//   DOIT ESP32 DEVKIT V1     github.com/tyme2tb/doit-esp32-devkit-v1,
//                            github.com/syauqibilfaqih/ESP32-DevKit-V1-DOIT (30 pins);
//                            github.com/davidkleymann/doit-esp32-devkit-kicad (36 pins)
//
// It needs the network. `npm test` does not run it. --cache DIR keeps the
// downloads in DIR and reuses them; --verbose prints a line for every pad.
//
// How a library pad becomes a Studio pad (the Studio has rectangles and
// circles only): a rect or roundrect keeps its width and height as a
// rectangle; a circle stays; an oval becomes the circle of its smaller extent.
// The fine-pitch packages also keep a roundrect's corner radius (its ratio
// times the pad's smaller side), and that is compared too.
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
const KICAD_TREE = 'https://gitlab.com/api/v4/projects/kicad%2Flibraries%2Fkicad-footprints/repository/tree?per_page=100';
const KICAD_MODULE_LIST = 'https://gitlab.com/api/v4/projects/kicad%2Flibraries%2Fkicad-footprints/repository/tree?path=Module.pretty&per_page=100';
// Files outside the two libraries are fetched at the commit they were read at.
const GITHUB = 'https://raw.githubusercontent.com/';
const ADAFRUIT_BMP280 = `${GITHUB}adafruit/Adafruit-BMP280-Breakout-PCB/1ba329baf692f9e681e0deb891c98ce6579a5c26/`;
const ADAFRUIT_OLED = `${GITHUB}adafruit/Adafruit-1.3inch-128x64-Mono-OLED-PCB/02c953af3a9c7c53d0c33faaa98a8aa1bffca5be/`;
const DOIT_A = `${GITHUB}tyme2tb/doit-esp32-devkit-v1/fd2cbcf201bd4ce3744ab6e2a1b603e3d5619806/kicad/`;
const DOIT_B = `${GITHUB}syauqibilfaqih/ESP32-DevKit-V1-DOIT/80365a4280304afcf2eb4fc615585154636d32ea/`;
const DOIT_36 = `${GITHUB}davidkleymann/doit-esp32-devkit-kicad/b2e04c1a098b96bd7f723cc8f78c61edc7eec676/ESP32-DOIT-DEVKIT.kicad_mod`;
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
    // A pad on the paste layer only is a stencil opening, not a land.
    if (!(child(pad, 'layers') || []).slice(1).some((l) => /Cu$/.test(str(l)))) continue;
    const at = child(pad, 'at');
    const size = child(pad, 'size');
    const drill = child(pad, 'drill');
    const turned = Math.abs(Number(at[3] || 0)) % 180 === 90;    // the pad's own rotation swaps its extents
    const w = Number(size[turned ? 2 : 1]);
    const h = Number(size[turned ? 1 : 2]);
    const ratio = child(pad, 'roundrect_rratio');
    out.push({
      num, type: pad[2], shape: pad[3],
      x: Number(at[1]), y: Number(at[2]), w, h,
      r: pad[3] === 'roundrect' && ratio ? Number(ratio[1]) * Math.min(w, h) : 0,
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
function comparePads(fp, kpads, { tol = 1e-6, mirror = false, padsFrom = null, round = false } = {}) {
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
    const shape = s.shape === want.shape && close(s.w, want.w, 1e-9) && close(s.h, want.h, 1e-9) && (!round || close(s.r || 0, k.r, 1e-9));
    const hole = close(s.drill, drill, 1e-9) && (fp.mount === 'smd') === (k.type === 'smd');
    // No Studio pad reaches past the library pad's own width and height.
    const inside = s.w <= k.w + 1e-9 && s.h <= k.h + 1e-9;
    check(at && shape && hole && (padsFrom || inside),
      `${fp.id} pad ${k.num}: ${s.shape} ${mm(s.w)}×${mm(s.h)}${round ? ` r ${mm(s.r || 0)}` : ''} drill ${mm(s.drill)} at ${mm(s.x - s1.x)}, ${mm(s.y - s1.y)} from pad 1`
      + ` | library ${k.shape} ${mm(k.w)}×${mm(k.h)}${round ? ` r ${mm(k.r)}` : ''} drill ${mm(drill)} at ${mm(ex)}, ${mm(ey)}${at ? '' : ' POSITION'}${shape ? '' : ' SHAPE'}${hole ? '' : ' DRILL'}${padsFrom || inside ? '' : ' LARGER'}`);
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

// ── P23: fine-pitch packages ────────────────────────────────────────────────

const FINE_LIB = { TQFP: 'Package_QFP', LQFP: 'Package_QFP', QFN: 'Package_DFN_QFN', TSSOP: 'Package_SO', SSOP: 'Package_SO', MSOP: 'Package_SO' };
const familyOf = (name) => /^[A-Z]+/.exec(name)[0];
const fineFile = (name) => `${KICAD_FP}${FINE_LIB[familyOf(name)]}.pretty/${name}.kicad_mod`;

/** Gap between two pads that may have rounded corners: their inner rectangles, less both radii. */
const roundGap = (a, b) => Math.hypot(
  Math.max(0, Math.abs(a.x - b.x) - (a.w / 2 - (a.r || 0)) - (b.w / 2 - (b.r || 0))),
  Math.max(0, Math.abs(a.y - b.y) - (a.h / 2 - (a.r || 0)) - (b.h / 2 - (b.r || 0))),
) - (a.r || 0) - (b.r || 0);
const minRoundGap = (pads) => {
  let best = Infinity;
  for (let i = 0; i < pads.length; i++) for (let j = i + 1; j < pads.length; j++) best = Math.min(best, roundGap(pads[i], pads[j]));
  return best;
};

/**
 * Does a library file hold what the Studio draws for these families: identical
 * pads in two or four rows at one pitch round the centre, numbered
 * counter-clockwise from the top of the left side, and for a QFN one more pad
 * in the middle? Read from the name and the file alone, not from the Studio.
 */
function plainRing(name, kpads) {
  const m = /^([A-Z]+)-(\d+)(-1EP)?_([\d.]+)x([\d.]+)mm_P([\d.]+)mm(?:_EP([\d.]+)x([\d.]+)mm)?(.*)$/.exec(name);
  if (!m) return 'its name is not a size';
  const [, family, pinText, ep, bodyW, bodyL, pitchText, epW, epH, rest] = m;
  const pins = Number(pinText);
  const pitch = Number(pitchText);
  const quad = family !== 'TSSOP' && family !== 'SSOP' && family !== 'MSOP';
  if (rest) return `it is a variant (${rest.replace(/^_/, '')})`;
  if (family === 'QFN' && !ep) return 'it has no exposed pad';
  if (quad && bodyW !== bodyL) return 'its body is not square';
  const ring = kpads.filter((k) => Number(k.num) >= 1 && Number(k.num) <= pins);
  const extra = kpads.filter((k) => !(Number(k.num) >= 1 && Number(k.num) <= pins));
  if (ring.some((k) => k.shape !== 'roundrect' && k.shape !== 'rect')) return 'some of its pads are not rectangles';
  const k1 = ring.find((k) => k.num === '1');
  if (!k1 || ring.length !== pins) return 'its pads are not numbered 1 to the pin count once each';
  const per = pins / (quad ? 4 : 2);
  const first = -((per - 1) * pitch) / 2;
  const c = -k1.x;
  const want = [];
  for (let i = 0; i < per; i++) want.push([-c, first + i * pitch, k1.w, k1.h]);
  if (quad) for (let i = 0; i < per; i++) want.push([first + i * pitch, c, k1.h, k1.w]);
  for (let i = 0; i < per; i++) want.push([c, -first - i * pitch, k1.w, k1.h]);
  if (quad) for (let i = 0; i < per; i++) want.push([-first - i * pitch, -c, k1.h, k1.w]);
  const off = want.filter(([x, y, w, h], i) => {
    const k = ring.find((p) => p.num === String(i + 1));
    return !k || !close(k.x, x, 1e-6) || !close(k.y, y, 1e-6) || !close(k.w, w, 1e-9) || !close(k.h, h, 1e-9) || !close(k.r, k1.r, 1e-9);
  }).length;
  if (off) return `${off} of its ${pins} pads are not where a ring of identical pads has them`;
  if (ep ? extra.length !== 1 || !close(extra[0].x, 0, 1e-9) || !close(extra[0].y, 0, 1e-9) || !close(extra[0].w, Number(epW), 1e-9) || !close(extra[0].h, Number(epH), 1e-9) : extra.length) return 'its exposed pad is not one pad of the named size in the middle';
  return '';
}

console.log('\n▸ P23 fine-pitch packages against the KiCad footprint library');
{
  let files = 0;
  const gaps = new Map();
  for (const k of F.FINE_PACKAGES) {
    const fp = F.fineFootprint(k.name);
    const tree = parseSexpr(await download(fineFile(k.name)));
    const kpads = kicadPads(tree);
    files += 1;
    group(`${fp.id}: ${fp.pads.length} pads with their corner radius, body and pad gap as ${FINE_LIB[k.family]}.pretty`, () => {
      comparePads(fp, kpads, { round: true });
      ok(str(tree[1]) === fp.id, `${fp.id}: the library file is named ${str(tree[1])}`);
      ok(plainRing(k.name, kpads) === '', `${fp.id}: the file is a plain ring of identical pads${plainRing(k.name, kpads) ? ` (${plainRing(k.name, kpads)})` : ''}`);
      compareBody(fp, tree, kpads);
      const mine = minRoundGap(fp.pads);
      const theirs = minRoundGap(kpads);
      gaps.set(mm(mine), (gaps.get(mm(mine)) || 0) + 1);
      ok(close(mine, theirs, 1e-9) && mine >= 0.2 - 1e-9, `${fp.id}: smallest gap between two pads ${mm(mine)} mm, the library's ${mm(theirs)} mm; the router's clearance is 0.2 mm`);
      if (k.ep) {
        const e = fp.pads.find((p) => p.num === fp.exposed);
        const ke = kpads.find((p) => p.num === String(k.pins + 1));
        ok(fp.exposed === String(k.pins + 1) && !!e && !!ke && ke.shape === 'rect' && !e.r, `${fp.id}: the exposed pad is pad ${k.pins + 1}, a plain rectangle in the library`);
      } else ok(!fp.exposed && kpads.length === k.pins, `${fp.id}: no exposed pad`);
    });
  }
  console.log(`  ${files} files; smallest pad gaps: ${[...gaps].sort((a, b) => Number(a[0]) - Number(b[0])).map(([g, n]) => `${g} mm × ${n}`).join(', ')}`);

  group('QFN-32 5 × 5 mm: with square corners the corner pads would be 0.177 mm apart, under the clearance', () => {
    const fp = F.fineFootprint('QFN-32-1EP_5x5mm_P0.5mm_EP3.1x3.1mm');
    const square = minRoundGap(fp.pads.map((p) => ({ ...p, r: 0 })));
    ok(close(square, Math.hypot(0.125, 0.125), 1e-9) && close(minRoundGap(fp.pads), Math.hypot(0.25, 0.25) - 0.125, 1e-9), `square ${mm(square)} mm, rounded ${mm(minRoundGap(fp.pads))} mm`);
  });

  // Files of the same families and pin counts the Studio leaves out: each for the reason it gives.
  for (const o of F.FINE_LEFT_OUT) {
    const kpads = kicadPads(parseSexpr(await download(fineFile(o.name))));
    const odd = plainRing(o.name, kpads);
    const gap = minRoundGap(kpads);
    group(`left out: ${o.name}`, () => {
      if (/0\.15 mm apart/.test(o.why)) ok(odd === '' && close(gap, 0.15, 1e-9), `a plain ring whose pads are ${mm(gap)} mm apart`);
      else ok(odd !== '', `not a plain ring: ${odd || 'but it is one'}`);
      ok(F.packageNamed(o.name)?.fp === null && F.packageNamed(o.name).why.includes(o.why), `the Studio: “${F.packageNamed(o.name)?.why}”`);
    });
  }

  // The library's file lists: nothing of these families and pin counts is missing from the two lists above.
  const listing = async (lib) => {
    const names = [];
    for (let page = 1; page < 40; page++) {
      const rows = JSON.parse(await download(`${KICAD_TREE}&path=${lib}.pretty&page=${page}`));
      if (!rows.length) break;
      for (const r of rows) if (/\.kicad_mod$/.test(r.name)) names.push(r.name.replace(/\.kicad_mod$/, ''));
    }
    return names;
  };
  const have = new Set(F.FINE_PACKAGES.map((k) => k.name));
  const left = new Set(F.FINE_LEFT_OUT.map((o) => o.name));
  const counts = new Set(F.FINE_PACKAGES.map((k) => `${k.family}-${k.pins}`));
  for (const lib of [...new Set(Object.values(FINE_LIB))]) {
    const names = await listing(lib);
    const mine = names.filter((n) => {
      const m = /^([A-Z]+)-(\d+)(-1EP)?_/.exec(n);
      return m && FINE_LIB[m[1]] === lib && counts.has(`${m[1]}-${m[2]}`);
    });
    // Two kinds are outside what is offered at all: the same lands with vias drilled in the exposed pad, and gull-wing packages with an exposed pad.
    const VIAS = /_ThermalVias(_[A-Za-z]+)?$/;
    const vias = mine.filter((n) => VIAS.test(n));
    const padded = mine.filter((n) => !VIAS.test(n) && /-1EP_/.test(n) && !/^QFN-/.test(n));
    const rest = mine.filter((n) => !vias.includes(n) && !padded.includes(n));
    group(`${lib}.pretty: ${names.length} files; ${rest.length} are of the Studio's families and pin counts, each offered or left out for a stated reason`, () => {
      ok(names.length > 50, `${names.length} files listed`);
      const stray = rest.filter((n) => !have.has(n) && !left.has(n));
      ok(stray.length === 0, `${rest.filter((n) => have.has(n)).length} offered, ${rest.filter((n) => left.has(n)).length} left out${stray.length ? `, NOT ACCOUNTED FOR: ${stray.join(', ')}` : ''}`);
      const gone = [...have, ...left].filter((n) => FINE_LIB[familyOf(n)] === lib && !names.includes(n));
      ok(gone.length === 0, gone.length ? `no longer in the library: ${gone.join(', ')}` : 'every file the Studio names is in the library');
      ok(vias.every((n) => have.has(n.replace(VIAS, '')) || left.has(n.replace(VIAS, '')) || !/^QFN-/.test(n)), `${vias.length} more are _ThermalVias variants and ${padded.length} are TQFP, LQFP or small-outline packages with an exposed pad: not offered`);
      for (const n of [...vias.slice(0, 1), ...padded.slice(0, 1)]) ok(!(F.packageNamed(n) || {}).fp, `the Studio gives ${n} no pattern`);
    });
  }

  // A short name is taken only when one file of the library fits it.
  group('short names: taken when the library has one such file, refused with the list when it has more', () => {
    const one = (text, id) => ok(F.packageNamed(text)?.fp?.id === id, `${text} is ${id}`);
    const many = (text, re) => ok(F.packageNamed(text)?.fp === null && re.test(F.packageNamed(text).why), `${text}: “${F.packageNamed(text)?.why}”`);
    one('LQFP48', 'LQFP-48_7x7mm_P0.5mm');
    one('TQFP-44', 'TQFP-44_10x10mm_P0.8mm');
    one('TQFP-32 7x7', 'TQFP-32_7x7mm_P0.8mm');
    one('QFN-32 5x5 EP3.1', 'QFN-32-1EP_5x5mm_P0.5mm_EP3.1x3.1mm');
    many('TQFP-32', /TQFP-32_5x5mm_P0\.5mm or TQFP-32_7x7mm_P0\.8mm/);
    many('QFN-32', /4 × 4 mm at 0\.4 mm pitch, 5 × 5 mm at 0\.5 mm pitch and 7 × 7 mm at 0\.65 mm pitch/);
    many('LQFP-64', /LQFP-64_10x10mm_P0\.5mm or LQFP-64_14x14mm_P0\.8mm.*LQFP-64_7x7mm_P0\.4mm/);
    // Checked against the library: every family and pin count with one file resolves, every one with more does not.
    const lists = {};
    for (const n of [...have, ...left]) { const key = /^[A-Z]+-\d+/.exec(n)[0]; (lists[key] = lists[key] || []).push(n); }
    for (const [key, list] of Object.entries(lists)) {
      const hit = F.packageNamed(key);
      ok(list.length === 1 && have.has(list[0]) ? hit?.fp?.id === list[0] : hit?.fp === null && !!hit.why, `${key}: ${list.length} file${list.length === 1 ? '' : 's'}, ${hit?.fp ? `taken as ${hit.fp.id}` : 'not taken'}`);
    }
  });

  // Which file a well-known part uses, from its KiCad symbol.
  const uses = [
    ['MCU_Microchip_ATmega', 'ATmega328P-A', 'Package_QFP:TQFP-32_7x7mm_P0.8mm'],
    ['MCU_Microchip_ATmega', 'ATmega328P-M', 'Package_DFN_QFN:QFN-32-1EP_5x5mm_P0.5mm_EP3.1x3.1mm'],
    ['MCU_Microchip_ATmega', 'ATmega32U4-M', 'Package_DFN_QFN:QFN-44-1EP_7x7mm_P0.5mm_EP5.2x5.2mm'],
    ['MCU_ST_STM32F1', 'STM32F103C8Tx', 'Package_QFP:LQFP-48_7x7mm_P0.5mm'],
    ['MCU_RaspberryPi', 'RP2040', 'Package_DFN_QFN:QFN-56-1EP_7x7mm_P0.4mm_EP3.2x3.2mm'],
    ['Interface_USB', 'FT232RL', 'Package_SO:SSOP-28_5.3x10.2mm_P0.65mm'],
    ['Interface_USB', 'CP2102N-Axx-xQFN24', 'Package_DFN_QFN:QFN-24-1EP_4x4mm_P0.5mm_EP2.6x2.6mm'],
  ];
  const symbols = [];
  for (const [lib, name, want] of uses) {
    const tree = parseSexpr(await download(`${KICAD_SYM}${lib}.kicad_symdir/${name}.kicad_sym`));
    const sym = children(tree, 'symbol').find((x) => str(x[1]) === name) || [];
    const footprint = str((children(sym, 'property').find((p) => str(p[1]) === 'Footprint') || [])[2]);
    symbols.push({ name, want, footprint, pins: kicadPins(tree, name) });
  }
  group('the files KiCad\'s own symbols name for seven common parts are among the Studio\'s', () => {
    for (const x of symbols) ok(x.footprint === x.want && have.has(x.want.split(':')[1]), `${x.name}: ${x.footprint}`);
    const rp = symbols.find((x) => x.name === 'RP2040');
    const cp = symbols.find((x) => x.name === 'CP2102N-Axx-xQFN24');
    ok(rp.pins[57] === 'GND' && F.fineFootprint(rp.want.split(':')[1]).exposed === '57', `RP2040: the exposed pad is pin 57, “${rp.pins[57]}”`);
    ok(!!cp.pins[25] && F.fineFootprint(cp.want.split(':')[1]).exposed === '25', `CP2102N: the exposed pad is pin 25, “${cp.pins[25]}”`);
    const ep = F.footprintFor({ id: 'x', type: 'ic', name: 'RP2040', footprint: rp.want.split(':')[1], x: 0, y: 0 }, ['57', '1']);
    const byName = F.footprintFor({ id: 'x', type: 'ic', name: 'RP2040', footprint: rp.want.split(':')[1], x: 0, y: 0 }, ['EP']);
    ok(ep.fp.pads[ep.pinPad.get('57')].num === '57' && byName.fp.pads[byName.pinPad.get('EP')].num === '57', 'a pin named 57 or EP lands on it');
  });
}

// ── P23: boards named by their maker ────────────────────────────────────────

/** The pads of one element of an Eagle board file, in board coordinates turned to the Studio's (y down), with their nets. */
function eaglePads(text, element) {
  const el = new RegExp(`<element name="${element}"([^>]*)>`).exec(text);
  if (!el) return [];
  const attr = (s, k) => (new RegExp(`\\b${k}="([^"]*)"`).exec(s) || [])[1];
  const pkg = new RegExp(`<package name="${attr(el[1], 'package').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"[^>]*>([\\s\\S]*?)</package>`).exec(text);
  const rot = attr(el[1], 'rot') || 'R0';
  const turn = (Number(rot.replace(/[^\d.]/g, '')) || 0) * Math.PI / 180;
  const flip = /^M/.test(rot) ? -1 : 1;
  const out = [];
  for (const m of pkg[1].matchAll(/<pad ([^>]*)>/g)) {
    const x = flip * Number(attr(m[1], 'x'));
    const y = Number(attr(m[1], 'y'));
    const name = attr(m[1], 'name');
    const net = [...text.matchAll(/<signal name="([^"]*)"[^>]*>([\s\S]*?)<\/signal>/g)].find((sg) => new RegExp(`<contactref element="${element}" pad="${name}"`).test(sg[2]));
    out.push({
      num: name, net: net ? net[1] : '',
      x: Number(attr(el[1], 'x')) + x * Math.cos(turn) - y * Math.sin(turn),
      y: -(Number(attr(el[1], 'y')) + x * Math.sin(turn) + y * Math.cos(turn)),
      w: Number(attr(m[1], 'diameter')), drill: Number(attr(m[1], 'drill')), mirrored: flip < 0,
    });
  }
  return out;
}
/** The silkscreen words of an Eagle board (top legend, layer 21), left to right. */
const eagleSilk = (text) => [...(/<plain>([\s\S]*?)<\/plain>/.exec(text) || ['', ''])[1].matchAll(/<text ([^>]*)>([^<]*)<\/text>/g)]
  .filter((m) => /layer="21"/.test(m[1])).map((m) => ({ x: Number(/\bx="([^"]*)"/.exec(m[1])[1]), y: Number(/\by="([^"]*)"/.exec(m[1])[1]), word: m[2].trim() })).sort((a, b) => a.x - b.x);
/** An Eagle net name as the names it holds: “SDI/SDA_5V” is SDI and SDA. */
const netNames = (net) => tokens(String(net).replace(/_[\d.]+V$/i, ''));

/** A row of header pads against positions from another drawing: same pitch, same order, pad 1 first. */
function compareRow(fp, pads, label, tol = 1e-6) {
  ok(fp.pads.length === pads.length, `${label}: ${pads.length} pads, the Studio has ${fp.pads.length}`);
  const s1 = fp.pads[0];
  const k1 = pads[0];
  for (let i = 0; i < pads.length; i++) {
    const s = fp.pads[i];
    const k = pads[i];
    ok(!!s && close(s.x - s1.x, k.x - k1.x, tol) && close(s.y - s1.y, k.y - k1.y, tol), `${label} pad ${i + 1}: ${s ? `${mm(s.x - s1.x)}, ${mm(s.y - s1.y)}` : 'missing'} from pad 1 | source ${mm(k.x - k1.x)}, ${mm(k.y - k1.y)}`);
  }
}
const headerPad = async (n) => kicadPads(parseSexpr(await download(`${KICAD_FP}Connector_PinHeader_2.54mm.pretty/PinHeader_1x${String(n).padStart(2, '0')}_P2.54mm_Vertical.kicad_mod`)));
const oneRow = (fp) => fp.body.w === 0 && fp.rows.length === 1 && fp.pads.every((p) => Math.abs(p.y - fp.rows[0].y) < 1e-9);

console.log('\n▸ P23 Adafruit BMP280 breakout against Adafruit\'s board files');
{
  const fp = F.ADAFRUIT_BMP280();
  const header = await headerPad(7);
  for (const [file, element, title] of [['Adafruit%20BMP280.brd', 'JP2', 'the breakout (product 2651)'], ['Adafruit%20BMP280%20STEMMA%20QT.brd', 'JP1', 'its STEMMA QT successor']]) {
    const brd = await download(ADAFRUIT_BMP280 + file);
    const pads = eaglePads(brd, element).sort((a, b) => Number(a.num) - Number(b.num));
    const silk = eagleSilk(brd).filter((t) => Math.abs(-t.y - pads[0].y) < 3 && t.word.length <= 4);
    group(`${title}: 7 pads at Adafruit's positions, in Adafruit's order, named as its nets and its silkscreen name them`, () => {
      compareRow(fp, pads, 'Adafruit BMP280');
      ok(pads.every((p) => !p.mirrored && p.drill === 1 && fp.pads[0].drill === 1 && fp.pads[0].w <= p.w), `Adafruit's pads are ${mm(pads[0].w)} mm drilled ${mm(pads[0].drill)} mm, on the top side; the Studio's ${mm(fp.pads[0].w)} mm drilled ${mm(fp.pads[0].drill)} mm`);
      ok(pads[0].x < pads[6].x && pads.every((p) => close(p.y, pads[0].y, 1e-9)), 'pad 1 is at the left of a horizontal row in the file\'s top view');
      const source = {};
      pads.forEach((p, i) => { source[p.num] = [...netNames(p.net), ...(silk.length === 7 ? [silk[i].word.toUpperCase()] : [])]; });
      ok(silk.length === 7 || element === 'JP1', `silkscreen beside the header: ${silk.map((t) => t.word).join(', ') || 'not read'}`);
      comparePins('Adafruit BMP280', F.ADAFRUIT_BMP280_PINS, source);
    });
  }
  group('the pads are those of KiCad PinHeader_1x07_P2.54mm_Vertical; one row, no body; found by name only', () => {
    comparePads(fp, header.map((k) => ({ ...k, ...(k.x === 0 ? { x: k.y, y: 0 } : {}) })));
    ok(oneRow(fp), 'one header row holds the 7 pads');
    ok(F.moduleNamed('Adafruit_BMP280')?.fp().id === fp.id && F.moduleNamed('LGA-8', 'BMP280') === null && F.moduleNamed('BMP280') === null, 'Footprint “Adafruit_BMP280” names it; the chip\'s own name and part number do not');
  });
}

console.log('\n▸ P23 SSD1306 OLED boards');
{
  const fp = F.ADAFRUIT_SSD1306();
  for (const file of ['Adafruit_SSD1306', 'Adafruit_SSD1306_No_Mounting_Holes']) {
    const tree = parseSexpr(await download(`${KICAD_FP}Display.pretty/${file}.kicad_mod`));
    group(`${fp.id}: 8 pads as Display.pretty/${file}`, () => {
      comparePads(fp, kicadPads(tree));
      ok(/Adafruit SSD1306 OLED 1\.3 inch 128x64/.test(str((child(tree, 'descr') || [])[1])), `the library file is for: ${str((child(tree, 'descr') || [])[1])}`);
      const fabY = kicadPoints(tree, 'F.Fab').map((p) => p[1]);
      ok(Math.max(...fabY) > 25 && Math.min(...fabY) > -4, `the board lies below the row: its outline runs from ${mm(Math.min(...fabY))} to ${mm(Math.max(...fabY))} mm`);
    });
  }
  const brd = await download(`${ADAFRUIT_OLED}Adafruit_1.3_128x64_OLED_Original.brd`);
  const pads = eaglePads(brd, 'JP1').sort((a, b) => Number(a.num) - Number(b.num));
  const display = /<element name="U1"([^>]*)>/.exec(brd);
  // Two words share a pad where the board prints two (SA0 and DC).
  const words = eagleSilk(brd).filter((t) => Math.abs(-t.y - pads[0].y) < 3 && t.word.length <= 4);
  const silk = [];
  for (const t of words) { if (silk.length && t.x - silk[silk.length - 1].x < 1.2) silk[silk.length - 1].words.push(t.word); else silk.push({ x: t.x, words: [t.word] }); }
  group('pin order and names as Adafruit\'s board file for the 1.3 inch OLED (product 938), seen from the display side', () => {
    compareRow(fp, pads, 'Adafruit 1.3 inch OLED');
    ok(!!display && !/rot="M/.test(display[1]) && pads.every((p) => !p.mirrored), 'the display and the header are on the top side of Adafruit\'s file, so its top view is the display side');
    const dim = [...brd.matchAll(/<wire x1="([-\d.]+)" y1="([-\d.]+)" x2="([-\d.]+)" y2="([-\d.]+)"[^>]*layer="20"/g)].flatMap((m) => [-Number(m[2]), -Number(m[4])]);
    ok(dim.length > 0 && pads[0].y - Math.min(...dim) < 5 && Math.max(...dim) - pads[0].y > 25, `the header is ${mm(pads[0].y - Math.min(...dim))} mm from the top edge of a ${mm(Math.max(...dim) - Math.min(...dim))} mm tall board, as in the KiCad file`);
    ok(silk.length === 8, `silkscreen beside the header: ${silk.map((t) => t.words.join('/')).join(', ')}`);
    const source = {};
    pads.forEach((p, i) => { source[p.num] = [...netNames(p.net), ...(silk.length === 8 ? silk[i].words.map((w) => w.toUpperCase()) : [])]; });
    comparePins('Adafruit 1.3 inch OLED', F.ADAFRUIT_SSD1306_PINS, source);
  });

  const er = F.ER_OLEDM091();
  const erTree = parseSexpr(await download(`${KICAD_FP}Display.pretty/${er.id}.kicad_mod`));
  const erSym = kicadPins(parseSexpr(await download(`${KICAD_SYM}Display_Graphic.kicad_symdir/${er.id}.kicad_sym`)), er.id);
  group(`${er.id}: 4 pads as Display.pretty/${er.id}; pin names as the KiCad symbol Display_Graphic:${er.id}`, () => {
    comparePads(er, kicadPads(erTree));
    ok(str(erTree[1]) === er.id && /SSD1306 OLED module, 0\.91 inch/.test(str((child(erTree, 'descr') || [])[1])), `the library file is for: ${str((child(erTree, 'descr') || [])[1])}`);
    comparePins('ER-OLEDM0.91-1x-I2C', F.ER_OLEDM091_PINS, Object.fromEntries(Object.entries(erSym).map(([pad, name]) => [pad, tokens(name)])));
    ok(Object.values(erSym).join(' ') === 'GND VCC SCL SDA', `the symbol's pins 1 to 4: ${Object.values(erSym).join(', ')}`);
  });
  group('each is one header row with no body, and neither is picked for a part that only says SSD1306 or OLED', () => {
    ok(oneRow(fp) && oneRow(er), 'one header row each');
    ok(F.moduleNamed('OLED-28', 'SSD1306') === null && F.moduleNamed('SSD1306') === null && F.moduleNamed('OLED') === null, 'the catalog\'s “OLED-28” / SSD1306 names neither');
    const choice = F.footprintFor({ id: 'x', type: 'generic', name: '0.96" I2C OLED', footprint: 'OLED-28', partNumber: 'SSD1306', x: 0, y: 0 }, ['GND', 'VCC', 'SCL', 'SDA']);
    ok(choice.fp.generic && /sold with GND first and with VCC first/.test(choice.reason) && /Adafruit_SSD1306/.test(choice.reason) && /ER_OLEDM0\.91_1x-I2C/.test(choice.reason), `the catalog's OLED: ${choice.fp.id}, “${choice.reason}”`);
  });
}

console.log('\n▸ P23 DOIT ESP32 DEVKIT V1, the 30-pin board: two footprints drawn independently of each other');
{
  const fp = F.DOIT_DEVKIT_V1_30();
  const header = await headerPad(15);
  const sources = [
    ['tyme2tb/doit-esp32-devkit-v1', `${DOIT_A}Footprints/esp32_devkit_v1_doit.kicad_mod`, `${DOIT_A}Symbols/esp32_devkit_v1_doit.kicad_sym`],
    ['syauqibilfaqih/ESP32-DevKit-V1-DOIT', `${DOIT_B}ESP32_Footprints.pretty/ESP32_30pin.kicad_mod`, `${DOIT_B}esp32_30pin_revised.kicad_sym`],
  ];
  // Both are top views; their pad numbers differ, so pads are matched by place: the top left hole of one on the top left hole of the other.
  const corner = (pads) => ({ x: Math.min(...pads.map((p) => p.x)), y: Math.min(...pads.map((p) => p.y)) });
  const mine = corner(fp.pads);
  const placed = [];
  for (const [repo, modUrl, symUrl] of sources) {
    const kpads = kicadPads(parseSexpr(await download(modUrl)));
    const symTree = parseSexpr(await download(symUrl));
    const names = kicadPins(symTree, str(children(symTree, 'symbol')[0][1]));
    const theirs = corner(kpads);
    const at = kpads.map((k) => ({ ...k, dx: k.x - theirs.x, dy: k.y - theirs.y, name: names[k.num] }));
    placed.push(at);
    group(`${repo}: 30 holes, each within 0.05 mm of the Studio's, and the name at each hole is the Studio's`, () => {
      ok(kpads.length === 30, `${kpads.length} pads`);
      const source = {};
      for (const k of at) {
        const s = fp.pads.find((p) => close(p.x - mine.x, k.dx, 0.05) && close(p.y - mine.y, k.dy, 0.05));
        ok(!!s, `its pad ${k.num} (${k.name}) at ${mm(k.dx)}, ${mm(k.dy)} from the top left hole${s ? ` is the Studio's pad ${s.num}` : ' has no pad of the Studio\'s within 0.05 mm'}`);
        if (s) source[s.num] = tokens(k.name);
      }
      comparePins(`DOIT 30-pin (${repo.split('/')[0]})`, F.DOIT_DEVKIT_V1_PINS, source);
      ok(Math.max(...kpads.map((k) => k.drill)) <= 0.8, `its holes are ${mm(Math.max(...kpads.map((k) => k.drill)))} mm, too small for a 0.64 mm square header pin; the Studio drills ${mm(fp.pads[0].drill)} mm`);
    });
  }
  group('the two footprints agree with each other on every hole, to 0.05 mm, and on the name at every hole', () => {
    for (const a of placed[0]) {
      const b = placed[1].find((k) => close(k.dx, a.dx, 0.05) && close(k.dy, a.dy, 0.05));
      const same = !!b && tokens(a.name).some((t) => [t, t.replace(/^IO/, 'GPIO'), t.replace(/^SENSOR_VP$/, 'GPIO36'), t.replace(/^SENSOR_VN$/, 'GPIO39'), t.replace(/^3V3$/, '3.3V')].some((v) => tokens(b.name).includes(v)));
      ok(same, `${mm(a.dx)}, ${mm(a.dy)}: ${a.name} | ${b ? b.name : 'no pad'}`);
    }
  });
  group('rows 25.4 mm apart, 15 pins a row at 2.54 mm; pads as KiCad PinHeader_1x15_P2.54mm_Vertical; two header rows, no body', () => {
    const pad = (n) => fp.pads.find((p) => p.num === String(n));
    ok(close(pad(16).x - pad(1).x, 25.4, 1e-9) && close(pad(2).y - pad(1).y, 2.54, 1e-9) && close(pad(15).y - pad(1).y, 35.56, 1e-9), `rows ${mm(pad(16).x - pad(1).x)} mm apart, pitch ${mm(pad(2).y - pad(1).y)} mm`);
    ok(fp.pads.every((p) => p.w === header[1].w && p.drill === header[1].drill && p.shape === (p.num === '1' ? 'rect' : 'circle')), `every pad ${mm(header[1].w)} mm drilled ${mm(header[1].drill)} mm, pad 1 square`);
    ok(fp.body.w === 0 && fp.rows.length === 2 && minGap(fp.pads) >= 0.2, `two rows; smallest gap between two pads ${mm(minGap(fp.pads))} mm`);
  });
  const big = kicadPads(parseSexpr(await download(DOIT_36)));
  group('“DOIT ESP32 DEVKIT V1” is also a 36-pin board, so the name without a pin count picks nothing', () => {
    ok(big.length === 36, `davidkleymann/doit-esp32-devkit-kicad, “DOIT Esp32 DevKit v1”: ${big.length} pads`);
    ok(F.moduleNamed('DOIT ESP32 DEVKIT V1') === null && F.moduleNamed('ESP32-DEVKIT-V1') === null && F.moduleNamed('DIP-38', 'ESP32-DEVKIT-V1') === null, 'neither that name nor the catalog\'s part number names a pattern');
    ok(F.moduleNamed('ESP32-DEVKIT-V1-30')?.fp().id === fp.id, 'Footprint “ESP32-DEVKIT-V1-30” does');
  });
}

console.log('\nNot checked here: which way up the Nano and DevKitC patterns are (both are the');
console.log('library\'s top view; read against Arduino\'s and Espressif\'s pinout diagrams by eye),');
console.log('body heights, any pinout of an IC (IC pins are placed by number only), and Aosong\'s');
console.log('data sheets for the DHT11 and DHT22, which are PDFs: their pin tables (1 VDD, 2 DATA,');
console.log('3 not connected, 4 GND) were read by eye and agree with the KiCad symbols checked above.');
console.log('Not checked here for P23: the photograph that shows the names printed on the 30-pin DOIT board');
console.log('(pinoutDOIT32devkitv1.png in tyme2tb/doit-esp32-devkit-v1) was read by eye; body heights of the');
console.log('fine-pitch families; solder paste (the Studio exports none); the pinout of any IC.');
console.log(`\nP19 and P23 land patterns against their published sources: ${total - failed}/${total}`);
process.exit(failed === 0 ? 0 : 1);
