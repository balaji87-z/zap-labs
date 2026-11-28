// Land patterns for the PCB (P18). A footprint is what the fab etches for a
// part: pad shapes, positions and drills. The schematic symbol says nothing
// about that, so every pattern here is a published one, and a part whose
// package the Studio does not know gets a plain pin header that is reported
// as generic everywhere it is exported.
//
// Units are millimetres. Local axes match the PCB view: x to the right, y
// down, origin at the centre of the pad pattern, pad 1 at the left.
//
// Sources (KiCad footprint library, gitlab.com/kicad/libraries/kicad-footprints,
// whose chip patterns are generated from the IPC-7351 nominal "N" density
// equations with IPC-SM-782 body sizes):
//   chip passives  Resistor_SMD R_0402_1005Metric … R_1206_3216Metric,
//                  Capacitor_SMD C_*, Inductor_SMD L_*, LED_SMD LED_*, Diode_SMD D_*
//   axial resistor Resistor_THT R_Axial_DIN0207_L6.3mm_D2.5mm_P10.16mm_Horizontal
//   axial diode    Diode_THT D_DO-41_SOD81_P10.16mm_Horizontal
//   LED            LED_THT LED_D5.0mm, LED_D3.0mm
//   radial cap     Capacitor_THT C_Disc_D5.0mm_W2.5mm_P2.50mm (pads, drill),
//                  CP_Radial_D10.0mm_P5.00mm
//   tactile switch Button_Switch_THT SW_PUSH_6mm
//   trimmer / pot  Potentiometer_THT Potentiometer_Bourns_3296W_Vertical,
//                  Potentiometer_Alps_RK163_Single_Horizontal
//   pin header     Connector_PinHeader_2.54mm PinHeader_1xNN_P2.54mm_Vertical
// KiCad draws chip pads with rounded corners; the pads here are plain
// rectangles of the same extents.

import type { CComp } from './model';
import { roleOf } from './solver.ts';
import { SYMBOLS, symbolFor } from '../../../site/js/viewer/schematic.mjs';

export type PadShape = 'rect' | 'circle';

export interface PadDef {
  num: string;          // pad number as printed on the footprint
  x: number;
  y: number;
  w: number;            // copper extent along x (the diameter for a circle)
  h: number;
  shape: PadShape;
  drill: number;        // plated hole diameter; 0 = surface-mount, top copper only
}

/** The part body as the 3D exports draw it: a box, or an upright cylinder of diameter w. */
export interface BodyDef { w: number; h: number; height: number; round: boolean }

export interface FootprintDef {
  id: string;           // package name used in the pick-and-place file
  label: string;        // plain description for lists
  mount: 'smd' | 'tht';
  pads: PadDef[];
  body: BodyDef;
  generic: boolean;     // a stand-in header, not the part's real land pattern
}

export type ChipSize = '0402' | '0603' | '0805' | '1206';
export type ChipFamily = 'resistor' | 'capacitor' | 'inductor' | 'led' | 'diode';

// [pad centre offset from the origin, pad width, pad height]
const CHIP: Record<ChipFamily, Record<ChipSize, [number, number, number]>> = {
  resistor: { '0402': [0.51, 0.54, 0.64], '0603': [0.825, 0.8, 0.95], '0805': [0.9125, 1.025, 1.4], '1206': [1.4625, 1.125, 1.75] },
  capacitor: { '0402': [0.48, 0.56, 0.62], '0603': [0.775, 0.9, 0.95], '0805': [0.95, 1.0, 1.45], '1206': [1.475, 1.15, 1.8] },
  inductor: { '0402': [0.485, 0.59, 0.64], '0603': [0.7875, 0.875, 0.95], '0805': [1.0625, 0.875, 1.2], '1206': [1.575, 1.05, 1.9] },
  led: { '0402': [0.485, 0.59, 0.64], '0603': [0.7875, 0.875, 0.95], '0805': [0.9375, 0.975, 1.4], '1206': [1.4, 1.25, 1.75] },
  diode: { '0402': [0.485, 0.59, 0.64], '0603': [0.7875, 0.875, 0.95], '0805': [0.9375, 0.975, 1.4], '1206': [1.4, 1.25, 1.75] },
};

// Body length × width from the size code (IPC-SM-782). The thickness is the
// usual thick-film chip resistor value; capacitors and LEDs of the same size
// code are often taller. It only affects the 3D exports.
const CHIP_BODY: Record<ChipSize, [number, number, number]> = {
  '0402': [1.0, 0.5, 0.35],
  '0603': [1.6, 0.8, 0.45],
  '0805': [2.0, 1.25, 0.5],
  '1206': [3.2, 1.6, 0.55],
};

const CHIP_PREFIX: Record<ChipFamily, string> = { resistor: 'R', capacitor: 'C', inductor: 'L', led: 'LED', diode: 'D' };
const METRIC: Record<ChipSize, string> = { '0402': '1005', '0603': '1608', '0805': '2012', '1206': '3216' };

export function chipFootprint(family: ChipFamily, size: ChipSize): FootprintDef {
  const [cx, w, h] = CHIP[family][size];
  const [bl, bw, bt] = CHIP_BODY[size];
  return {
    id: `${CHIP_PREFIX[family]}_${size}_${METRIC[size]}Metric`,
    label: `${size} chip, IPC-7351 nominal`,
    mount: 'smd',
    pads: [
      { num: '1', x: -cx, y: 0, w, h, shape: 'rect', drill: 0 },
      { num: '2', x: cx, y: 0, w, h, shape: 'rect', drill: 0 },
    ],
    body: { w: bl, h: bw, height: bt, round: false },
    generic: false,
  };
}

const tht = (num: string, x: number, y: number, d: number, drill: number, square = false): PadDef =>
  ({ num, x, y, w: d, h: d, shape: square ? 'rect' : 'circle', drill });

/** Two leads on a line: pad 1 square, pad 2 round. */
function twoLead(id: string, label: string, pitch: number, pad: number, drill: number, body: BodyDef): FootprintDef {
  return {
    id, label, mount: 'tht',
    pads: [tht('1', -pitch / 2, 0, pad, drill, true), tht('2', pitch / 2, 0, pad, drill)],
    body, generic: false,
  };
}

export const AXIAL_RESISTOR = (): FootprintDef => twoLead(
  'R_Axial_DIN0207_P10.16mm', 'axial, 10.16 mm pitch, 0.8 mm drill', 10.16, 1.6, 0.8,
  { w: 6.3, h: 2.5, height: 2.5, round: false });
export const AXIAL_DIODE = (): FootprintDef => twoLead(
  'D_DO-41_P10.16mm', 'axial DO-41, 10.16 mm pitch, 1.1 mm drill', 10.16, 2.2, 1.1,
  { w: 5.2, h: 2.7, height: 2.7, round: false });
export const LED_5MM = (): FootprintDef => twoLead(
  'LED_D5.0mm', '5 mm LED, 2.54 mm pitch, 0.9 mm drill', 2.54, 1.8, 0.9,
  { w: 5.0, h: 5.0, height: 8.6, round: true });
export const LED_3MM = (): FootprintDef => twoLead(
  'LED_D3.0mm', '3 mm LED, 2.54 mm pitch, 0.9 mm drill', 2.54, 1.8, 0.9,
  { w: 3.0, h: 3.0, height: 5.3, round: true });
// The library pattern is 2.50 mm; the pitch here is the 2.54 mm grid, which
// the same leads fit.
export const CAP_RADIAL = (): FootprintDef => twoLead(
  'C_Radial_D5.0mm_P2.54mm', 'radial, 2.54 mm pitch, 0.8 mm drill', 2.54, 1.6, 0.8,
  { w: 5.0, h: 5.0, height: 7.0, round: true });
export const CAP_RADIAL_5MM = (): FootprintDef => twoLead(
  'CP_Radial_D10.0mm_P5.00mm', 'radial electrolytic, 5.0 mm pitch, 1.0 mm drill', 5.0, 2.0, 1.0,
  { w: 10.0, h: 10.0, height: 16.0, round: true });

// 6 × 6 mm tactile switch: four pins on a 6.5 × 4.5 mm rectangle. Inside the
// switch pins 1 and 3 are one terminal and pins 2 and 4 the other, which is
// how the schematic symbol draws them.
export const TACTILE_6MM = (): FootprintDef => ({
  id: 'SW_PUSH_6mm', label: '6 × 6 mm tactile switch, 6.5 × 4.5 mm pins, 1.1 mm drill', mount: 'tht',
  pads: [
    tht('1', -3.25, -2.25, 2.0, 1.1, true), tht('3', 3.25, -2.25, 2.0, 1.1),
    tht('2', -3.25, 2.25, 2.0, 1.1), tht('4', 3.25, 2.25, 2.0, 1.1),
  ],
  body: { w: 6.0, h: 6.0, height: 3.5, round: false },
  generic: false,
});

// Three pins in a row, wiper in the middle.
export const POT_TRIMMER = (): FootprintDef => ({
  id: 'Potentiometer_3296W_P2.54mm', label: 'trimmer, 3 pins at 2.54 mm, 0.8 mm drill', mount: 'tht',
  pads: [tht('1', -2.54, 0, 1.44, 0.8, true), tht('2', 0, 0, 1.44, 0.8), tht('3', 2.54, 0, 1.44, 0.8)],
  body: { w: 9.5, h: 4.8, height: 10.0, round: false },
  generic: false,
});
export const POT_PANEL = (): FootprintDef => ({
  id: 'Potentiometer_RK163_P5.00mm', label: '16 mm potentiometer, 3 pins at 5.0 mm, 1.2 mm drill', mount: 'tht',
  pads: [tht('1', -5, 0, 3.0, 1.2, true), tht('2', 0, 0, 3.0, 1.2), tht('3', 5, 0, 3.0, 1.2)],
  body: { w: 16.0, h: 16.0, height: 9.0, round: true },
  generic: false,
});

/** A single row of n pins at 2.54 mm. The 3D body is the plastic base only. */
export function pinHeader(n: number, generic: boolean): FootprintDef {
  const count = Math.max(1, Math.floor(n));
  const x0 = -((count - 1) * 2.54) / 2;
  return {
    id: `PinHeader_1x${String(count).padStart(2, '0')}_P2.54mm`,
    label: `1×${count} pin header, 2.54 mm pitch, 1.0 mm drill`,
    mount: 'tht',
    pads: Array.from({ length: count }, (_, i) => tht(String(i + 1), x0 + i * 2.54, 0, 1.7, 1.0, i === 0)),
    body: { w: count * 2.54, h: 2.54, height: 2.54, round: false },
    generic,
  };
}

// ── Choosing a footprint for a part ─────────────────────────────────────────

export interface FootprintChoice {
  fp: FootprintDef | null;
  /** Pin name → index into fp.pads. */
  pinPad: Map<string, number>;
  /** Why the part has a stand-in header, or no footprint at all. */
  reason: string;
  /** 'label' = a net label (ground or named rail), not a physical part. */
  skip: '' | 'label' | 'no-pins';
}

const natural = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true });

function familyOf(c: CComp): ChipFamily | null {
  const role = roleOf(c);
  if (role === 'resistor' || role === 'capacitor' || role === 'inductor' || role === 'led' || role === 'diode') return role;
  const sym = symbolFor(c);
  if (sym === 'resistor' || sym === 'capacitor' || sym === 'led') return sym;
  return null;
}

// The first pad's names, then the second's. Diodes follow the usual library
// convention: pad 1 (the square one, marked on the silkscreen) is the cathode.
const FIRST = /^(pin1|1|positive|pos|\+|p|a)$/i;
const SECOND = /^(pin2|2|negative|neg|-|−|n|b)$/i;
const ANODE = /^(anode|a|pin1|1|positive|\+)$/i;
const CATHODE = /^(cathode|k|c|pin2|2|negative|-|−)$/i;

/** Two pins onto two pads; names nobody recognises fill the free pads in order. */
function twoPinMap(pins: string[], polar: boolean): Map<string, number> | null {
  if (pins.length > 2) return null;
  const out = new Map<string, number>();
  const used = new Set<number>();
  const firstPad = polar ? 1 : 0;      // the anode is pad 2 on a diode
  const first = polar ? ANODE : FIRST;
  const second = polar ? CATHODE : SECOND;
  for (const p of pins) {
    const idx = first.test(p) ? firstPad : second.test(p) ? 1 - firstPad : -1;
    if (idx >= 0 && !used.has(idx)) { out.set(p, idx); used.add(idx); }
  }
  // Unnamed pins in wiring order, the first taking the first (or anode) pad:
  // the same assumption the solver states when a diode's pins are unlabelled.
  const order = [firstPad, 1 - firstPad];
  for (const p of pins) {
    if (out.has(p)) continue;
    const idx = order.find((i) => !used.has(i));
    if (idx === undefined) return null;
    out.set(p, idx);
    used.add(idx);
  }
  return out;
}

/** Named pads first (by alias), the rest onto free pads in pad order. */
function aliasMap(pins: string[], fp: FootprintDef, alias: Array<[RegExp, string]>): Map<string, number> | null {
  if (pins.length > fp.pads.length) return null;
  const out = new Map<string, number>();
  const used = new Set<number>();
  for (const p of pins) {
    const hit = alias.find(([re]) => re.test(p));
    const idx = hit ? fp.pads.findIndex((pad) => pad.num === hit[1]) : -1;
    if (idx >= 0 && !used.has(idx)) { out.set(p, idx); used.add(idx); }
  }
  for (const p of pins) {
    if (out.has(p)) continue;
    const idx = fp.pads.findIndex((_, i) => !used.has(i));
    if (idx < 0) return null;
    out.set(p, idx);
    used.add(idx);
  }
  return out;
}

const BUTTON_ALIAS: Array<[RegExp, string]> = [
  [/^(pin)?1$/i, '1'], [/^(pin)?2$/i, '2'], [/^(pin)?3$/i, '3'], [/^(pin)?4$/i, '4'],
];
const POT_ALIAS: Array<[RegExp, string]> = [
  [/^(pin)?1$|^ccw$/i, '1'], [/^(wiper|w|(pin)?2)$/i, '2'], [/^(pin)?3$|^cw$/i, '3'],
];

function header(pins: string[], reason: string): FootprintChoice {
  const fp = pinHeader(pins.length, true);
  return { fp, pinPad: new Map(pins.map((p, i) => [p, i])), reason, skip: '' };
}

/**
 * The footprint for a part and which pad each of its pins lands on.
 * `netPins` are the pin names the design's nets use on this part, in the
 * order they first appear.
 */
export function footprintFor(c: CComp, netPins: string[]): FootprintChoice {
  const role = roleOf(c);
  if (role === 'ground' || role === 'rail') {
    return { fp: null, pinPad: new Map(), reason: 'a net label, not a part', skip: 'label' };
  }

  // Every pin the symbol declares, then the ones only the nets name.
  const def = SYMBOLS[symbolFor(c)] || SYMBOLS.generic;
  const declared = Object.keys(def.pins);
  const extra = netPins.filter((p) => !declared.includes(p)).sort(natural);
  const text = String(c.footprint || '').trim();
  const lower = text.toLowerCase();

  if (role === 'supply') {
    // Two pins so the board can be powered: + then −.
    const pins = netPins.slice(0, 2);
    const fp = { ...pinHeader(2, false), label: 'power input, 1×2 pin header, 2.54 mm pitch, 1.0 mm drill' };
    if (netPins.length > 2) return header([...netPins].sort(natural), 'a supply with more than two pins');
    return { fp, pinPad: new Map(pins.map((p, i) => [p, i])), reason: '', skip: '' };
  }

  const family = familyOf(c);
  if (family && role !== 'potentiometer') {
    const polar = family === 'led' || family === 'diode';
    const map = twoPinMap(netPins, polar);
    const size = (/(?:^|[^0-9])(0402|0603|0805|1206)(?:[^0-9]|$)/.exec(lower) || [])[1] as ChipSize | undefined;
    const through = lower === '' || /^(tht|th|through[- ]?hole|axial|radial|dip)$/.test(lower) || /\b(tht|axial|radial)\b/.test(lower);
    if (!map) return header([...declared, ...extra], `${netPins.length} pins on a two-pin part`);
    if (size) return { fp: chipFootprint(family, size), pinPad: map, reason: '', skip: '' };
    if (through) {
      const fp = family === 'resistor' || family === 'inductor' ? AXIAL_RESISTOR()
        : family === 'diode' ? AXIAL_DIODE()
        : family === 'led' ? (/\b3\s*mm\b/.test(lower) ? LED_3MM() : LED_5MM())
        : (/\b5(\.0+)?\s*mm\b|p5/.test(lower) ? CAP_RADIAL_5MM() : CAP_RADIAL());
      return { fp, pinPad: map, reason: '', skip: '' };
    }
    return header(netPins.length ? [...netPins] : ['1', '2'], `the footprint “${text}” is not in the Studio's library`);
  }

  if (role === 'potentiometer') {
    const fp = /panel/.test(lower) ? POT_PANEL() : POT_TRIMMER();
    const map = aliasMap(netPins, fp, POT_ALIAS);
    if (map && (lower === '' || /^(tht|th|panel)$/.test(lower))) return { fp, pinPad: map, reason: '', skip: '' };
    return header([...declared, ...extra], map ? `the footprint “${text}” is not in the Studio's library` : 'more than three pins on a potentiometer');
  }

  if (role === 'switch') {
    const fp = TACTILE_6MM();
    const map = aliasMap(netPins, fp, BUTTON_ALIAS);
    if (map && (lower === '' || /^(tht|th)$/.test(lower) || /6\s*(x|×)\s*6|tact/.test(lower))) return { fp, pinPad: map, reason: '', skip: '' };
    return header([...declared, ...extra], map ? `the footprint “${text}” is not in the Studio's library` : 'more than four pins on a switch');
  }

  const pins = [...declared, ...extra];
  if (!pins.length) return { fp: null, pinPad: new Map(), reason: 'no pin of this part is on a net, so its pins are unknown', skip: 'no-pins' };
  return header(pins, text
    ? `the footprint “${text}” is not in the Studio's library`
    : 'the Studio has no land pattern for this part');
}
