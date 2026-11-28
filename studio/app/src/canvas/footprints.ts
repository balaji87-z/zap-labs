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
//   DIP            Package_DIP DIP-NN_W7.62mm, DIP-NN_W15.24mm
//   SOIC           Package_SO SOIC-8_3.9x4.9mm_P1.27mm, SOIC-14_3.9x8.7mm_P1.27mm,
//                  SOIC-16_3.9x9.9mm_P1.27mm
//   SOT-23         Package_TO_SOT_SMD SOT-23, SOT-23-5, SOT-23-6
//   TO-220, TO-92  Package_TO_SOT_THT TO-220-3_Vertical, TO-92_Inline_Wide
//   TQFP, LQFP     Package_QFP, the files named in FINE_ROWS
//   QFN            Package_DFN_QFN, the files named in FINE_ROWS
//   TSSOP, SSOP,   Package_SO, the files named in FINE_ROWS
//   MSOP
//   DHT11, DHT22   Sensor Aosong_DHT11_5.5x12.0_P2.54mm, ASAIR_AM2302_P2.54mm_Vertical
//   buzzer         Buzzer_Beeper Buzzer_12x9.5RM7.6
//   Arduino        Module Arduino_UNO_R3 (mirrored, see below), Arduino_Nano
//   ESP32-DevKitC  Espressif's own library, github.com/espressif/kicad-libraries,
//                  Espressif.pretty/ESP32-DevKitC (pin positions only)
//   DOIT DEVKIT V1 two independent footprints on GitHub (see DOIT_DEVKIT_V1_PINS)
//   OLED modules   Display Adafruit_SSD1306, ER_OLEDM0.91_1x-I2C
//   BMP280 board   Adafruit's board file (see ADAFRUIT_BMP280_PINS)
//
// Pads are rectangles and circles, because the copper check and the Gerber
// apertures are exact for those. A rectangle may have rounded corners (`r`):
// the fine-pitch packages keep the library's, the older patterns do not. For
// those a KiCad rounded rectangle is the rectangle of the same extents (its
// flat edges, which are what face the next pad, do not move). A KiCad oval
// becomes the circle of its smaller extent, which lies inside the oval.
//
// scripts/studio-p19-footprints-verify.mjs downloads those library files and
// compares every pad of the IC, module, sensor and buzzer patterns with the
// numbers here.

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
  r?: number;           // corner radius of a rect pad; absent = square corners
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
  /**
   * Module patterns only: each header row as a box (centre and size, local
   * axes). A module pattern is rows of holes with free board between them, so
   * the rows, not the box around all of them, are what the silkscreen outlines
   * and what another part can overlap.
   */
  rows?: Array<{ x: number; y: number; w: number; h: number }>;
  /** The number of the exposed pad under a QFN's body, when the package has one. */
  exposed?: string;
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

// ── IC packages ─────────────────────────────────────────────────────────────
// Drawn as the library draws them, seen from the top: pad 1 at the top left,
// numbers running down the left side and back up the right. Body length and
// width are the library's fabrication outline. Body heights are typical seated
// heights for the package family; they are not in the footprint files and
// only shape the 3D envelopes.

const smd = (num: string, x: number, y: number, w: number, h: number): PadDef =>
  ({ num, x, y, w, h, shape: 'rect', drill: 0 });

/** Two columns of pads numbered counter-clockwise from the top left. */
function dualRow(pins: number, pitch: number, pad: (num: string, x: number, y: number, first: boolean) => PadDef, half: number): PadDef[] {
  const per = pins / 2;
  const top = -((per - 1) * pitch) / 2;
  const out: PadDef[] = [];
  for (let i = 0; i < per; i++) out.push(pad(String(i + 1), -half, top + i * pitch, i === 0));
  for (let i = 0; i < per; i++) out.push(pad(String(per + i + 1), half, top + (per - 1 - i) * pitch, false));
  return out;
}

export const DIP_NARROW = [4, 6, 8, 10, 12, 14, 16, 18, 20, 22, 24, 28];
export const DIP_WIDE = [24, 28, 32, 40, 48];

/** DIP, 2.54 mm pitch, rows 7.62 mm apart (300 mil) or 15.24 mm (600 mil). */
export function dipFootprint(pins: number, wide = false): FootprintDef | null {
  if (!(wide ? DIP_WIDE : DIP_NARROW).includes(pins)) return null;
  const rows = wide ? 15.24 : 7.62;
  return {
    id: `DIP-${pins}_W${rows}mm`,
    label: `DIP-${pins}, rows ${rows} mm apart (${wide ? 600 : 300} mil), 2.54 mm pitch, 0.8 mm drill`,
    mount: 'tht',
    pads: dualRow(pins, 2.54, (num, x, y, first) => tht(num, x, y, 1.6, 0.8, first), rows / 2),
    body: { w: wide ? 14.73 : 6.35, h: (pins / 2) * 2.54, height: 3.8, round: false },
    generic: false,
  };
}

// Narrow-body SOIC (JEDEC MS-012, 3.9 mm wide): pins → body length.
const SOIC_LENGTH: Record<number, [number, string]> = { 8: [4.9, '4.9'], 14: [8.65, '8.7'], 16: [9.9, '9.9'] };
export const SOIC_PINS = [8, 14, 16];

/** Narrow SOIC, 1.27 mm pitch: pads 1.95 × 0.6 mm, 0.67 mm apart. */
export function soicFootprint(pins: number): FootprintDef | null {
  const size = SOIC_LENGTH[pins];
  if (!size) return null;
  return {
    id: `SOIC-${pins}_3.9x${size[1]}mm_P1.27mm`,
    label: `SOIC-${pins}, 3.9 mm body, 1.27 mm pitch`,
    mount: 'smd',
    pads: dualRow(pins, 1.27, (num, x, y) => smd(num, x, y, 1.95, 0.6), 2.475),
    body: { w: 3.9, h: size[0], height: 1.75, round: false },
    generic: false,
  };
}

export const SOT23_PINS = [3, 5, 6];

/** SOT-23 (three leads), SOT-23-5 and SOT-23-6, 0.95 mm pitch. */
export function sot23Footprint(pins: number): FootprintDef | null {
  if (pins === 3) {
    return {
      id: 'SOT-23', label: 'SOT-23, 3 leads', mount: 'smd',
      pads: [smd('1', -0.9375, -0.95, 1.475, 0.6), smd('2', -0.9375, 0.95, 1.475, 0.6), smd('3', 0.9375, 0, 1.475, 0.6)],
      body: { w: 1.3, h: 2.9, height: 1.1, round: false },
      generic: false,
    };
  }
  if (pins !== 5 && pins !== 6) return null;
  const all = dualRow(6, 0.95, (num, x, y) => smd(num, x, y, 1.325, 0.6), 1.1375);
  // SOT-23-5 is the six-lead pattern without the middle pad on the right.
  const pads = pins === 6 ? all : [all[0], all[1], all[2], { ...all[3], num: '4' }, { ...all[5], num: '5' }];
  return {
    id: `SOT-23-${pins}`, label: `SOT-23-${pins}, 0.95 mm pitch`, mount: 'smd',
    pads,
    body: { w: 1.6, h: 2.9, height: 1.45, round: false },
    generic: false,
  };
}

// TO-220, three leads, standing up. The origin is the centre of the body,
// which sits 0.95 mm behind the row of leads.
export const TO220 = (): FootprintDef => ({
  id: 'TO-220-3_Vertical', label: 'TO-220, 3 leads at 2.54 mm, upright, 1.1 mm drill', mount: 'tht',
  pads: [
    { num: '1', x: -2.54, y: 0.95, w: 1.905, h: 2.0, shape: 'rect', drill: 1.1 },
    tht('2', 0, 0.95, 1.905, 1.1), tht('3', 2.54, 0.95, 1.905, 1.1),
  ],
  body: { w: 10.0, h: 4.4, height: 19.0, round: false },
  generic: false,
});

// TO-92 with its three leads spread to 2.54 mm, in a line. The narrow 1.27 mm
// pattern is not offered: its pads are 0.22 mm apart with a 0.15 mm ring.
export const TO92 = (): FootprintDef => ({
  id: 'TO-92_Inline_Wide', label: 'TO-92, 3 leads spread to 2.54 mm in a line, 0.8 mm drill', mount: 'tht',
  pads: [tht('1', -2.54, 0, 1.5, 0.8, true), tht('2', 0, 0, 1.5, 0.8), tht('3', 2.54, 0, 1.5, 0.8)],
  body: { w: 4.96, h: 4.96, height: 7.0, round: true },
  generic: false,
});

// ── Fine-pitch SMD packages (P23) ───────────────────────────────────────────
// TQFP and LQFP (KiCad Package_QFP), QFN with one exposed pad (Package_DFN_QFN),
// TSSOP, SSOP and MSOP (Package_SO). Each row is one library file: its name,
// then the distance of a pad's centre from the package centre, the pad's
// length (across the body edge) and its width (along it). Pin count, body,
// pitch and exposed pad are read from the name, which is the library's.
//
// The pads keep the library's rounded corners (a quarter of the pad's width;
// the trailing 0 marks the few files with square ones). With square corners
// the last pad of one side of a QFN and the first of the next would be
// 0.177 mm apart where the library's are 0.229 mm.
type FineRow = [name: string, centre: number, length: number, width: number, square?: 0];
const FINE_ROWS: FineRow[] = [
  ['LQFP-100_14x14mm_P0.5mm', 7.675, 1.6, 0.3], ['LQFP-32_5x5mm_P0.5mm', 3.175, 1.5, 0.3], ['LQFP-32_7x7mm_P0.8mm', 4.175, 1.5, 0.5],
  ['LQFP-44_10x10mm_P0.8mm', 5.6625, 1.475, 0.55], ['LQFP-48_7x7mm_P0.5mm', 4.1625, 1.475, 0.3], ['LQFP-64_10x10mm_P0.5mm', 5.675, 1.55, 0.3],
  ['LQFP-64_14x14mm_P0.8mm', 7.675, 1.5, 0.55], ['TQFP-100_12x12mm_P0.4mm', 6.6625, 1.475, 0.2], ['TQFP-100_14x14mm_P0.5mm', 7.6625, 1.475, 0.3],
  ['TQFP-32_5x5mm_P0.5mm', 3.1625, 1.475, 0.3], ['TQFP-32_7x7mm_P0.8mm', 4.1625, 1.475, 0.55], ['TQFP-44_10x10mm_P0.8mm', 5.6625, 1.475, 0.55],
  ['TQFP-48_7x7mm_P0.5mm', 4.1625, 1.475, 0.3], ['TQFP-64_10x10mm_P0.5mm', 5.6625, 1.475, 0.3], ['TQFP-64_14x14mm_P0.8mm', 7.6625, 1.475, 0.55],
  ['QFN-16-1EP_3x3mm_P0.5mm_EP1.45x1.45mm', 1.4375, 0.875, 0.25], ['QFN-16-1EP_3x3mm_P0.5mm_EP1.675x1.675mm', 1.45625, 0.8375, 0.25],
  ['QFN-16-1EP_3x3mm_P0.5mm_EP1.75x1.75mm', 1.4625, 0.775, 0.25], ['QFN-16-1EP_3x3mm_P0.5mm_EP1.7x1.7mm', 1.4625, 0.825, 0.25],
  ['QFN-16-1EP_3x3mm_P0.5mm_EP1.9x1.9mm', 1.5125, 0.675, 0.25], ['QFN-16-1EP_4x4mm_P0.5mm_EP2.45x2.45mm', 1.95, 0.8, 0.25],
  ['QFN-16-1EP_4x4mm_P0.65mm_EP2.15x2.15mm', 1.8375, 1.075, 0.3], ['QFN-16-1EP_4x4mm_P0.65mm_EP2.1x2.1mm', 1.95, 0.85, 0.3],
  ['QFN-16-1EP_4x4mm_P0.65mm_EP2.5x2.5mm', 1.9375, 0.825, 0.3], ['QFN-16-1EP_4x4mm_P0.65mm_EP2.7x2.7mm', 1.9625, 0.825, 0.3],
  ['QFN-16-1EP_5x5mm_P0.8mm_EP2.7x2.7mm', 2.325, 1.05, 0.35], ['QFN-20-1EP_3.5x3.5mm_P0.5mm_EP2x2mm', 1.6875, 0.875, 0.25],
  ['QFN-20-1EP_3x3mm_P0.4mm_EP1.65x1.65mm', 1.45, 0.85, 0.2], ['QFN-20-1EP_4x4mm_P0.5mm_EP2.5x2.5mm', 1.9375, 0.825, 0.25],
  ['QFN-20-1EP_4x4mm_P0.5mm_EP2.6x2.6mm', 1.925, 0.85, 0.25], ['QFN-20-1EP_4x4mm_P0.5mm_EP2.7x2.7mm', 1.95, 0.8, 0.25],
  ['QFN-20-1EP_5x5mm_P0.65mm_EP3.35x3.35mm', 2.45, 0.8, 0.3], ['QFN-24-1EP_4x4mm_P0.5mm_EP2.15x2.15mm', 1.9375, 0.875, 0.25],
  ['QFN-24-1EP_4x4mm_P0.5mm_EP2.5x2.5mm', 1.95, 0.8, 0.25], ['QFN-24-1EP_4x4mm_P0.5mm_EP2.65x2.65mm', 1.95, 0.85, 0.3],
  ['QFN-24-1EP_4x4mm_P0.5mm_EP2.6x2.6mm', 1.9375, 0.825, 0.25], ['QFN-24-1EP_4x4mm_P0.5mm_EP2.75x2.75mm', 1.975, 0.8, 0.25],
  ['QFN-24-1EP_4x4mm_P0.5mm_EP2.7x2.6mm', 1.975, 0.8, 0.25], ['QFN-24-1EP_4x4mm_P0.5mm_EP2.7x2.7mm', 1.9625, 0.825, 0.25],
  ['QFN-24-1EP_4x4mm_P0.5mm_EP2.8x2.8mm', 1.9875, 0.775, 0.25], ['QFN-24-1EP_5x5mm_P0.65mm_EP3.4x3.4mm', 2.45, 0.85, 0.25],
  ['QFN-24-1EP_5x5mm_P0.65mm_EP3.6x3.6mm', 2.4375, 0.825, 0.25], ['QFN-28-1EP_4x4mm_P0.4mm_EP2.3x2.3mm', 1.9375, 0.825, 0.2],
  ['QFN-28-1EP_5x5mm_P0.5mm_EP2.7x2.7mm', 2.3125, 1.075, 0.25], ['QFN-28-1EP_5x5mm_P0.5mm_EP3.1x3.1mm', 2.375, 0.95, 0.25],
  ['QFN-28-1EP_5x5mm_P0.5mm_EP3.25x3.25mm', 2.4, 0.9, 0.25], ['QFN-28-1EP_5x5mm_P0.5mm_EP3.35x3.35mm', 2.45, 0.8, 0.25],
  ['QFN-28-1EP_5x5mm_P0.5mm_EP3.75x3.75mm', 2.4625, 0.775, 0.25], ['QFN-28-1EP_6x6mm_P0.65mm_EP4.25x4.25mm', 2.8375, 1.025, 0.3],
  ['QFN-28-1EP_6x6mm_P0.65mm_EP4.8x4.8mm', 2.9875, 0.775, 0.3], ['QFN-32-1EP_4x4mm_P0.4mm_EP2.9x2.9mm', 2, 0.7, 0.2],
  ['QFN-32-1EP_5x5mm_P0.5mm_EP3.1x3.1mm', 2.4375, 0.875, 0.25], ['QFN-32-1EP_5x5mm_P0.5mm_EP3.3x3.3mm', 2.4375, 0.875, 0.25],
  ['QFN-32-1EP_5x5mm_P0.5mm_EP3.45x3.45mm', 2.4375, 0.875, 0.25], ['QFN-32-1EP_5x5mm_P0.5mm_EP3.65x3.65mm', 2.475, 0.75, 0.25],
  ['QFN-32-1EP_5x5mm_P0.5mm_EP3.6x3.6mm', 2.45, 0.8, 0.25], ['QFN-32-1EP_5x5mm_P0.5mm_EP3.7x3.7mm', 2.45, 0.8, 0.25],
  ['QFN-32-1EP_7x7mm_P0.65mm_EP4.65x4.65mm', 3.3375, 1.025, 0.35], ['QFN-32-1EP_7x7mm_P0.65mm_EP4.7x4.7mm', 3.325, 1.1, 0.3],
  ['QFN-32-1EP_7x7mm_P0.65mm_EP5.4x5.4mm', 3.45, 0.85, 0.25], ['QFN-40-1EP_5x5mm_P0.4mm_EP3.8x3.8mm', 2.4875, 0.775, 0.2],
  ['QFN-40-1EP_6x6mm_P0.5mm_EP4.6x4.6mm', 2.9375, 0.825, 0.25], ['QFN-44-1EP_7x7mm_P0.5mm_EP5.15x5.15mm', 3.4375, 0.875, 0.25],
  ['QFN-44-1EP_7x7mm_P0.5mm_EP5.2x5.2mm', 3.3375, 1.075, 0.25], ['QFN-44-1EP_8x8mm_P0.65mm_EP6.45x6.45mm', 3.9375, 0.825, 0.35],
  ['QFN-44-1EP_9x9mm_P0.65mm_EP7.5x7.5mm', 4.3, 0.6, 0.33, 0], ['QFN-48-1EP_6x6mm_P0.4mm_EP4.2x4.2mm', 2.95, 0.85, 0.2],
  ['QFN-48-1EP_6x6mm_P0.4mm_EP4.3x4.3mm', 2.95, 0.8, 0.2], ['QFN-48-1EP_6x6mm_P0.4mm_EP4.4x4.4mm', 2.925, 0.85, 0.2],
  ['QFN-48-1EP_6x6mm_P0.4mm_EP4.66x4.66mm', 2.94, 0.82, 0.2], ['QFN-48-1EP_6x6mm_P0.4mm_EP4.6x4.6mm', 2.95, 0.8, 0.2],
  ['QFN-48-1EP_7x7mm_P0.5mm_EP3.5x3.5mm', 3.45, 0.8, 0.25], ['QFN-48-1EP_7x7mm_P0.5mm_EP5.15x5.15mm', 3.4375, 0.875, 0.25],
  ['QFN-48-1EP_7x7mm_P0.5mm_EP5.1x5.1mm', 3.45, 0.8, 0.25], ['QFN-48-1EP_7x7mm_P0.5mm_EP5.3x5.3mm', 3.45, 0.8, 0.25],
  ['QFN-48-1EP_7x7mm_P0.5mm_EP5.45x5.45mm', 3.45, 0.85, 0.25], ['QFN-48-1EP_7x7mm_P0.5mm_EP5.6x5.6mm', 3.4375, 0.875, 0.25],
  ['QFN-48-1EP_7x7mm_P0.5mm_EP5.7x5.7mm', 3.45, 0.8, 0.25], ['QFN-48-1EP_8x8mm_P0.5mm_EP6.2x6.2mm', 3.875, 0.95, 0.25],
  ['QFN-56-1EP_7x7mm_P0.4mm_EP3.2x3.2mm', 3.4375, 0.875, 0.2], ['QFN-56-1EP_7x7mm_P0.4mm_EP4x4mm', 3.45, 0.8, 0.2],
  ['QFN-56-1EP_7x7mm_P0.4mm_EP5.6x5.6mm', 3.4375, 0.875, 0.2], ['QFN-56-1EP_8x8mm_P0.5mm_EP4.3x4.3mm', 3.9375, 0.875, 0.25],
  ['QFN-56-1EP_8x8mm_P0.5mm_EP4.5x5.2mm', 3.9375, 0.875, 0.25], ['QFN-56-1EP_8x8mm_P0.5mm_EP5.6x5.6mm', 3.9375, 0.875, 0.25],
  ['QFN-56-1EP_8x8mm_P0.5mm_EP5.9x5.9mm', 3.9375, 0.875, 0.25], ['QFN-56-1EP_8x8mm_P0.5mm_EP6.1x6.1mm', 3.9375, 0.875, 0.25],
  ['MSOP-8_3x3mm_P0.65mm', 2.1125, 1.625, 0.4], ['SSOP-16_3.9x4.9mm_P0.635mm', 2.625, 1.65, 0.4], ['SSOP-16_4.4x5.2mm_P0.65mm', 2.9, 1, 0.4, 0],
  ['SSOP-20_3.9x8.7mm_P0.635mm', 2.6, 1.2, 0.4, 0], ['SSOP-20_4.4x6.5mm_P0.65mm', 2.875, 1.55, 0.4], ['SSOP-20_5.3x7.2mm_P0.65mm', 3.5, 1.9, 0.4],
  ['SSOP-24_3.9x8.7mm_P0.635mm', 2.6, 1.2, 0.4, 0], ['SSOP-24_5.3x8.2mm_P0.65mm', 3.5, 1.9, 0.4], ['SSOP-28_3.9x9.9mm_P0.635mm', 2.6, 1.2, 0.4, 0],
  ['SSOP-28_5.3x10.2mm_P0.65mm', 3.5, 1.9, 0.4], ['TSSOP-14_4.4x5mm_P0.65mm', 2.875, 1.55, 0.4], ['TSSOP-16_4.4x5mm_P0.65mm', 2.8625, 1.475, 0.4],
  ['TSSOP-20_4.4x5mm_P0.5mm', 2.8625, 1.475, 0.3], ['TSSOP-20_4.4x6.5mm_P0.65mm', 2.8625, 1.475, 0.4],
  ['TSSOP-24_4.4x6.5mm_P0.5mm', 2.8625, 1.475, 0.3], ['TSSOP-24_4.4x7.8mm_P0.65mm', 2.8625, 1.475, 0.4],
  ['TSSOP-24_6.1x7.8mm_P0.65mm', 3.7125, 1.475, 0.4], ['TSSOP-28_4.4x7.8mm_P0.5mm', 2.8625, 1.475, 0.3],
  ['TSSOP-28_4.4x9.7mm_P0.65mm', 2.8625, 1.475, 0.4], ['TSSOP-28_6.1x7.8mm_P0.5mm', 3.7125, 1.475, 0.3],
  ['TSSOP-28_6.1x9.7mm_P0.65mm', 3.7125, 1.475, 0.4], ['TSSOP-28_8x9.7mm_P0.65mm', 4.6625, 1.475, 0.4], ['TSSOP-8_3x3mm_P0.65mm', 2.15, 1.1, 0.4, 0],
  ['TSSOP-8_4.4x3mm_P0.65mm', 2.8625, 1.475, 0.4],
];

// Library files of the same families and pin counts that are left out, and why.
const FINE_CLOSE = [
  'LQFP-64_7x7mm_P0.4mm', 'TQFP-64_7x7mm_P0.4mm', 'QFN-28-1EP_4x4mm_P0.4mm_EP2.4x2.4mm', 'QFN-40-1EP_5x5mm_P0.4mm_EP3.6x3.6mm',
  'MSOP-10_3x3mm_P0.5mm', 'SSOP-16_5.3x6.2mm_P0.65mm', 'TSSOP-14_4.4x3.6mm_P0.4mm', 'TSSOP-16_4.4x3.6mm_P0.4mm',
  'TSSOP-20_4.4x5mm_P0.4mm', 'TSSOP-24_4.4x5mm_P0.4mm',
];
const FINE_ODD = [
  'QFN-16-1EP_1.8x2.6mm_P0.4mm_EP0.7x1.5mm', 'QFN-16-1EP_4x4mm_P0.65mm_EP2.7x2.7mm_PullBack', 'QFN-20-1EP_3x3mm_P0.45mm_EP1.6x1.6mm',
  'QFN-20-1EP_3x4mm_P0.5mm_EP1.65x2.65mm', 'QFN-20-1EP_4x5mm_P0.5mm_EP2.65x3.65mm', 'QFN-24-1EP_3x3mm_P0.4mm_EP1.75x1.6mm',
  'QFN-24-1EP_3x4mm_P0.4mm_EP1.65x2.65mm', 'QFN-24-1EP_4x5mm_P0.5mm_EP2.65x3.65mm', 'QFN-24-1EP_5x5mm_P0.65mm_EP3.25x3.25mm',
  'QFN-24-1EP_5x5mm_P0.65mm_EP3.2x3.2mm', 'QFN-28-1EP_3x6mm_P0.5mm_EP1.7x4.75mm', 'QFN-28-1EP_4x4mm_P0.45mm_EP2.4x2.4mm',
  'QFN-28-1EP_4x4mm_P0.45mm_EP2.6x2.6mm', 'QFN-28-1EP_4x5mm_P0.5mm_EP2.65x3.65mm', 'QFN-28-1EP_5x6mm_P0.5mm_EP3.65x4.65mm',
  'QFN-28_4x4mm_P0.5mm', 'QFN-32-1EP_4x4mm_P0.4mm_EP2.65x2.65mm', 'QFN-48-1EP_5x5mm_P0.35mm_EP3.7x3.7mm',
];
export const FINE_LEFT_OUT: Array<{ name: string; why: string }> = [
  ...FINE_CLOSE.map((name) => ({ name, why: 'its pads are 0.15 mm apart, under the 0.2 mm the Studio keeps between copper' })),
  ...FINE_ODD.map((name) => ({ name, why: 'it is not a ring of identical pads round a square body with one exposed pad, which is all the Studio draws' })),
];

export type FineFamily = 'TQFP' | 'LQFP' | 'QFN' | 'TSSOP' | 'SSOP' | 'MSOP';
export interface FinePackage {
  name: string; family: FineFamily; pins: number;
  bodyW: number; bodyL: number; pitch: number;
  ep: [number, number] | null;
  centre: number; length: number; width: number; radius: number;
}

const FINE_NAME = /^(TQFP|LQFP|QFN|TSSOP|SSOP|MSOP)-(\d+)(?:-1EP)?_([\d.]+)x([\d.]+)mm_P([\d.]+)mm(?:_EP([\d.]+)x([\d.]+)mm)?/;
const fineParts = (name: string) => {
  const m = FINE_NAME.exec(name)!;
  return { family: m[1] as FineFamily, pins: Number(m[2]), bodyW: Number(m[3]), bodyL: Number(m[4]), pitch: Number(m[5]), ep: m[6] ? [Number(m[6]), Number(m[7])] as [number, number] : null };
};
export const FINE_PACKAGES: FinePackage[] = FINE_ROWS.map(([name, centre, length, width, square]) => ({
  name, ...fineParts(name), centre, length, width, radius: square === 0 ? 0 : Math.min(length, width) / 4,
}));

// Seated heights are each family's usual maximum; they are not in the
// footprint files and only shape the 3D envelopes.
const FINE_HEIGHT: Record<FineFamily, number> = { TQFP: 1.2, LQFP: 1.6, QFN: 0.9, TSSOP: 1.2, SSOP: 2.0, MSOP: 1.1 };
const QUAD = (family: FineFamily): boolean => family === 'TQFP' || family === 'LQFP' || family === 'QFN';
// Sums of pitches carry binary noise; a nanometre grid removes it.
const nm = (v: number): number => Math.round(v * 1e6) / 1e6 + 0;
const times = (a: number, b: number): string => `${a} × ${b}`;

/**
 * One fine-pitch package by its library name. Pads are numbered
 * counter-clockwise from the top of the left side, as the library numbers
 * them; the exposed pad of a QFN is the pad after the last pin.
 */
export function fineFootprint(name: string): FootprintDef | null {
  const k = FINE_PACKAGES.find((p) => p.name === name);
  if (!k) return null;
  const quad = QUAD(k.family);
  const per = k.pins / (quad ? 4 : 2);
  const first = -((per - 1) * k.pitch) / 2;
  const along = (i: number): number => nm(first + i * k.pitch);
  const r = k.radius ? { r: k.radius } : {};
  const side = (num: number, x: number, y: number): PadDef => ({ num: String(num), x, y, w: k.length, h: k.width, shape: 'rect', drill: 0, ...r });
  const end = (num: number, x: number, y: number): PadDef => ({ num: String(num), x, y, w: k.width, h: k.length, shape: 'rect', drill: 0, ...r });
  const pads: PadDef[] = [];
  for (let i = 0; i < per; i++) pads.push(side(i + 1, -k.centre, along(i)));
  if (quad) for (let i = 0; i < per; i++) pads.push(end(per + i + 1, along(i), k.centre));
  for (let i = 0; i < per; i++) pads.push(side((quad ? 2 : 1) * per + i + 1, k.centre, along(per - 1 - i)));
  if (quad) for (let i = 0; i < per; i++) pads.push(end(3 * per + i + 1, along(per - 1 - i), -k.centre));
  if (k.ep) pads.push({ num: String(k.pins + 1), x: 0, y: 0, w: k.ep[0], h: k.ep[1], shape: 'rect', drill: 0 });
  return {
    id: k.name,
    label: `${k.family}-${k.pins}, ${times(k.bodyW, k.bodyL)} mm body, ${k.pitch} mm pitch${k.ep ? `, exposed pad ${times(k.ep[0], k.ep[1])} mm (pad ${k.pins + 1})` : ''}`,
    mount: 'smd',
    pads,
    body: { w: k.bodyW, h: k.bodyL, height: FINE_HEIGHT[k.family], round: false },
    generic: false,
    ...(k.ep ? { exposed: String(k.pins + 1) } : {}),
  };
}

// ── Sensors and sounders ────────────────────────────────────────────────────
// Bodies are the library's fabrication outline. Heights are the usual outline
// figures for these parts; they are not in the footprint files and only shape
// the 3D envelopes.

const dhtPads = (y: number): PadDef[] => [1, 2, 3, 4].map((n) => tht(String(n), (n - 2.5) * 2.54, y, 1.5, 0.8, n === 1));

// Aosong DHT11, the bare sensor: four pins in a row at 2.54 mm, the body
// standing on them and centred over the row.
export const DHT11 = (): FootprintDef => ({
  id: 'Aosong_DHT11_5.5x12.0_P2.54mm', label: 'DHT11, 4 pins in a row at 2.54 mm, 0.8 mm drill', mount: 'tht',
  pads: dhtPads(0),
  body: { w: 12.0, h: 5.5, height: 15.5, round: false },
  generic: false,
});

// Aosong DHT22 (AM2302), the bare sensor standing up: the same four pins. The
// body is not centred over them: with pad 1 at the left it reaches 2.5 mm
// above the row and 5.3 mm below it, so the origin is the centre of the body
// and the row sits 1.4 mm above it.
export const AM2302 = (): FootprintDef => ({
  id: 'ASAIR_AM2302_P2.54mm_Vertical', label: 'DHT22 (AM2302), 4 pins in a row at 2.54 mm, 0.8 mm drill', mount: 'tht',
  pads: dhtPads(-1.4),
  body: { w: 15.4, h: 7.8, height: 25.1, round: false },
  generic: false,
});

// A 12 mm buzzer, 9.5 mm tall, with its two pins 7.6 mm apart. Pad 1, the
// square one, is the + pin: the library pattern prints “+” beside pad 1 and
// KiCad's Device:Buzzer symbol names pin 1 “+”.
export const BUZZER_12MM = (): FootprintDef => ({
  id: 'Buzzer_12x9.5RM7.6', label: '12 mm buzzer, pins 7.6 mm apart, 1.0 mm drill', mount: 'tht',
  pads: [tht('1', -3.8, 0, 2.0, 1.0, true), tht('2', 3.8, 0, 2.0, 1.0)],
  body: { w: 12.0, h: 12.0, height: 9.5, round: true },
  generic: false,
});

// ── Module header layouts ───────────────────────────────────────────────────
// A module pattern is the rows of holes the board's headers go into. It has
// no body: the board between the rows is free, and what stands in the holes
// (pins, sockets, the module itself) is not modelled.

const NO_BODY: BodyDef = { w: 0, h: 0, height: 0, round: false };

/**
 * Pad number → the names a schematic pin may use for it, in capitals. The
 * first pad that lists a name gets it, so a name carried by several pins of
 * the board (GND) always lands on the first of them.
 */
export type Pinout = Record<string, string[]>;

const span = (first: number, count: number, name: (i: number) => string[]): Pinout =>
  Object.fromEntries(Array.from({ length: count }, (_, i) => [String(first + i), name(i)]));

// Arduino Uno R3. Pad numbers and names: KiCad symbol MCU_Module:Arduino_UNO_R3.
// Checked against Arduino's own pinout diagram
// (content.arduino.cc/assets/Pinout-UNOrev3_latest.png), which also gives
// D14 to D19 as the digital names of A0 to A5, and against the pad names of
// SparkFun's shield footprint (SparkFun-Boards.lbr, UNO_R3_SHIELD).
// SDA and SCL are the two pins beside AREF; on the board they are the same
// nets as A4 and A5.
export const UNO_R3_PINS: Pinout = {
  1: ['NC'], 2: ['IOREF'], 3: ['RESET', 'RST'], 4: ['3V3', '3.3V'], 5: ['5V'], 6: ['GND'], 7: ['GND', 'GND2'], 8: ['VIN'],
  ...span(9, 6, (i) => [`A${i}`, `D${14 + i}`]),
  15: ['D0', 'RX'], 16: ['D1', 'TX'],
  ...span(17, 12, (i) => [`D${2 + i}`]),
  29: ['GND', 'GND3'], 30: ['AREF'], 31: ['SDA'], 32: ['SCL'],
};

// Arduino Nano. Pad numbers and names: KiCad symbols MCU_Module:Arduino_Nano_v3.x
// and v2.x (pin 1 is D1/TX). Checked against Arduino's own pinout diagram
// (content.arduino.cc/assets/Pinout-NANO_latest.png).
export const NANO_PINS: Pinout = {
  1: ['D1', 'TX'], 2: ['D0', 'RX'], 3: ['RESET', 'RST'], 4: ['GND'],
  ...span(5, 12, (i) => [`D${2 + i}`]),
  17: ['3V3', '3.3V'], 18: ['AREF'],
  ...span(19, 6, (i) => [`A${i}`, `D${14 + i}`]),
  25: ['A6'], 26: ['A7'], 27: ['5V'], 28: ['RESET', 'RESET2', 'RST2'], 29: ['GND', 'GND2'], 30: ['VIN'],
};

// Espressif ESP32-DevKitC V4. Pad numbers: the ESP32-DevKitC symbol of
// Espressif's KiCad library. Names: the J2 and J3 header tables of Espressif's
// user guide for this board (docs.espressif.com, esp32-devkitc/user_guide),
// where pad 1 to 19 are J2 pin 1 to 19 and pad 38 down to 20 are J3 pin 1 to 19.
// The board prints D0 to D3 on its flash pins (GPIO7 to GPIO10); those names
// are not accepted here because elsewhere they mean GPIO0 to GPIO3.
const gpio = (n: number, ...more: string[]): string[] => [`GPIO${n}`, `IO${n}`, ...more];
export const DEVKITC_V4_PINS: Pinout = {
  1: ['3V3', '3.3V'], 2: ['EN', 'CHIP_PU'], 3: gpio(36, 'VP', 'SENSOR_VP'), 4: gpio(39, 'VN', 'SENSOR_VN'),
  5: gpio(34), 6: gpio(35), 7: gpio(32), 8: gpio(33), 9: gpio(25), 10: gpio(26), 11: gpio(27), 12: gpio(14), 13: gpio(12),
  14: ['GND'], 15: gpio(13), 16: gpio(9), 17: gpio(10), 18: gpio(11, 'CMD'), 19: ['5V'],
  20: gpio(6, 'CLK'), 21: gpio(7), 22: gpio(8), 23: gpio(15), 24: gpio(2), 25: gpio(0), 26: gpio(4), 27: gpio(16), 28: gpio(17),
  29: gpio(5), 30: gpio(18), 31: gpio(19), 32: ['GND', 'GND2'], 33: gpio(21), 34: gpio(3, 'RX'), 35: gpio(1, 'TX'),
  36: gpio(22), 37: gpio(23), 38: ['GND', 'GND3'],
};

// DOIT ESP32 DEVKIT V1, the 30-pin board. DOIT publishes no footprint and the
// board is in neither KiCad's nor Espressif's library, so this pinout rests on
// two footprints drawn independently of each other, with their symbols:
// github.com/tyme2tb/doit-esp32-devkit-v1 (esp32_devkit_v1_doit) and
// github.com/syauqibilfaqih/ESP32-DevKit-V1-DOIT (ESP32_30pin, from the KiCad
// forum). They agree on every hole and on the name at every hole, and the
// names are the ones printed along the two edges of the board in the
// photograph in the first of those repositories. Pad numbers run
// counter-clockwise from EN, as the first footprint numbers them. The board
// prints D and the GPIO number (D4 is GPIO4); VP, VN, TX0, RX0, TX2 and RX2
// are printed without one.
const dgpio = (n: number, ...more: string[]): string[] => [...gpio(n), `D${n}`, ...more];
export const DOIT_DEVKIT_V1_PINS: Pinout = {
  1: ['EN'], 2: gpio(36, 'VP', 'SENSOR_VP'), 3: gpio(39, 'VN', 'SENSOR_VN'),
  4: dgpio(34), 5: dgpio(35), 6: dgpio(32), 7: dgpio(33), 8: dgpio(25), 9: dgpio(26), 10: dgpio(27), 11: dgpio(14), 12: dgpio(12), 13: dgpio(13),
  14: ['GND'], 15: ['VIN'], 16: ['3V3', '3.3V'], 17: ['GND', 'GND2'],
  18: dgpio(15), 19: dgpio(2), 20: dgpio(4), 21: gpio(16, 'RX2'), 22: gpio(17, 'TX2'), 23: dgpio(5), 24: dgpio(18), 25: dgpio(19), 26: dgpio(21),
  27: gpio(3, 'RX0', 'RX'), 28: gpio(1, 'TX0', 'TX'), 29: dgpio(22), 30: dgpio(23),
};

// Adafruit BMP280 breakout (product 2651, and its STEMMA QT successor, which
// keeps the header). Names: the silkscreen and the nets of Adafruit's own
// board file, github.com/adafruit/Adafruit-BMP280-Breakout-PCB
// (“Adafruit BMP280.brd”), whose nets call SCK also SCL, SDI also SDA and
// SDO also ADR. VCC is not a name of this board: it has VIN and 3Vo.
export const ADAFRUIT_BMP280_PINS: Pinout = {
  1: ['VIN'], 2: ['3VO', '3V3', '3.3V'], 3: ['GND'], 4: ['SCK', 'SCL'], 5: ['SDO', 'ADR'], 6: ['SDI', 'SDA'], 7: ['CS'],
};

// Adafruit 1.3 inch 128×64 SSD1306 OLED (product 938, the board KiCad's
// Display:Adafruit_SSD1306 is drawn for). Names: the silkscreen (Data, Clk,
// SA0 and DC, Rst, CS, 3v3, Vin, Gnd) and the nets of Adafruit's own board
// file, github.com/adafruit/Adafruit-1.3inch-128x64-Mono-OLED-PCB
// (“Adafruit_1.3_128x64_OLED_Original.brd”).
export const ADAFRUIT_SSD1306_PINS: Pinout = {
  1: ['DATA', 'SDA', 'MOSI'], 2: ['CLK', 'SCL', 'SCK', 'SCLK'], 3: ['DC', 'SA0'], 4: ['RST', 'RESET'], 5: ['CS'],
  6: ['3V3', '3.3V'], 7: ['VIN'], 8: ['GND'],
};

// EastRising ER-OLEDM0.91-1x-I2C, a 0.91 inch 128×32 SSD1306 module with a
// four-pin header. Names: KiCad symbol Display_Graphic:ER_OLEDM0.91_1x-I2C.
export const ER_OLEDM091_PINS: Pinout = { 1: ['GND'], 2: ['VCC'], 3: ['SCL'], 4: ['SDA'] };

interface Row { first: number; count: number; x: number; y: number; dx: number; dy: number }

/** A module pattern from its header rows; the origin moves to the centre of the pads. */
function moduleFootprint(id: string, label: string, pad: number, drill: number, rows: Row[]): FootprintDef {
  const raw = rows.flatMap((r) => Array.from({ length: r.count }, (_, i) => ({ num: r.first + i, x: r.x + i * r.dx, y: r.y + i * r.dy })));
  const xs = raw.map((p) => p.x);
  const ys = raw.map((p) => p.y);
  const cx = (Math.min(...xs) + Math.max(...xs)) / 2;
  const cy = (Math.min(...ys) + Math.max(...ys)) / 2;
  // Sums of 2.54 mm steps carry binary noise; a nanometre grid removes it.
  const nm = (v: number) => Math.round(v * 1e6) / 1e6 + 0;
  return {
    id, label, mount: 'tht',
    pads: raw.sort((a, b) => a.num - b.num).map((p) => tht(String(p.num), nm(p.x - cx), nm(p.y - cy), pad, drill, p.num === 1)),
    body: NO_BODY,
    generic: false,
    rows: rows.map((r) => {
      const ex = r.x + (r.count - 1) * r.dx;
      const ey = r.y + (r.count - 1) * r.dy;
      return { x: nm((r.x + ex) / 2 - cx), y: nm((r.y + ey) / 2 - cy), w: nm(Math.abs(ex - r.x) + 2.54), h: nm(Math.abs(ey - r.y) + 2.54) };
    }),
  };
}

// The four headers of an Arduino Uno R3 as a shield sees them: this board
// sits on top of the Uno, both seen from above, USB end to the left, digital
// pins along the top. The digital header beside AREF is 4.064 mm (0.160 in)
// from the D0 to D7 header, so it is off the 2.54 mm grid of the other three.
//
// KiCad's Module:Arduino_UNO_R3 holds the same holes seen from the Uno's
// underside (it is for a board the Uno is plugged onto face down), so this is
// that file mirrored top to bottom. The handedness is the one of Arduino's
// pinout diagram and of SparkFun's shield footprint. The KiCad file rounds
// the offset header to 0.01 mm; the positions here are the exact inch values.
// The Uno's four mounting holes are not part of the pattern.
export const ARDUINO_UNO_R3_SHIELD = (): FootprintDef => moduleFootprint(
  'Arduino_UNO_R3_Shield', 'Arduino Uno R3 shield headers, seen from above the shield, 32 pins, 1.0 mm drill', 1.6, 1.0, [
    { first: 1, count: 8, x: 0, y: 0, dx: 2.54, dy: 0 },             // NC … VIN
    { first: 9, count: 6, x: 22.86, y: 0, dx: 2.54, dy: 0 },         // A0 … A5
    { first: 15, count: 8, x: 35.56, y: -48.26, dx: -2.54, dy: 0 },  // D0 … D7
    { first: 23, count: 10, x: 13.716, y: -48.26, dx: -2.54, dy: 0 }, // D8 … SCL
  ]);

// Arduino Nano: two rows of 15, 15.24 mm apart, the Nano plugged in from
// above, component side up. Pad 1 (D1/TX) is at the top left, so the USB
// socket is at the bottom.
export const ARDUINO_NANO = (): FootprintDef => moduleFootprint(
  'Arduino_Nano', 'Arduino Nano, 2×15 pins, rows 15.24 mm apart, 1.0 mm drill', 1.6, 1.0, [
    { first: 1, count: 15, x: 0, y: 0, dx: 0, dy: 2.54 },
    { first: 16, count: 15, x: 15.24, y: 35.56, dx: 0, dy: -2.54 },
  ]);

// Espressif ESP32-DevKitC V4: two rows of 19, 25.4 mm apart, the board plugged
// in from above. Pad 1 (3V3) is at the top left, at the antenna end. Row
// spacing, pin count and numbering are Espressif's footprint. Its pads are
// 2.0 × 1.2 mm ovals with a 0.8 mm drill; the pads here are the 1.7 mm,
// 1.0 mm drill pads of the 2.54 mm pin-header pattern instead, because that
// is what is soldered in: header pins or a socket strip.
export const ESP32_DEVKITC_V4 = (): FootprintDef => moduleFootprint(
  'ESP32-DevKitC-V4', 'Espressif ESP32-DevKitC V4, 2×19 pins, rows 25.4 mm apart, 1.0 mm drill', 1.7, 1.0, [
    { first: 1, count: 19, x: 0, y: 0, dx: 0, dy: 2.54 },
    { first: 20, count: 19, x: 25.4, y: 45.72, dx: 0, dy: -2.54 },
  ]);

// DOIT ESP32 DEVKIT V1 with 30 pins: two rows of 15, 25.4 mm apart, the board
// plugged in from above. Pad 1 (EN) is at the top left, at the antenna end;
// the USB socket is at the bottom. Positions are those of the two footprints
// named at DOIT_DEVKIT_V1_PINS. Their pads are 1.524 mm with a 0.76 or 0.8 mm
// drill, too small for header pins; the pads here are the pin-header
// pattern's, as for the DevKitC.
export const DOIT_DEVKIT_V1_30 = (): FootprintDef => moduleFootprint(
  'ESP32-DEVKIT-V1-30', 'DOIT ESP32 DEVKIT V1 (30 pins), 2×15 pins, rows 25.4 mm apart, 1.0 mm drill', 1.7, 1.0, [
    { first: 1, count: 15, x: 0, y: 0, dx: 0, dy: 2.54 },
    { first: 16, count: 15, x: 25.4, y: 35.56, dx: 0, dy: -2.54 },
  ]);

// Breakout boards on one row of header pins. The pattern is the row; the
// board that stands on it is not modelled. Seen from above with the board's
// printed side up, pad 1 is at the left.
//
// Adafruit BMP280: seven pins along the bottom edge of the board, so the
// board lies above the row. Positions: Adafruit's board file; its pads are
// 1.778 mm with a 1.0 mm drill.
export const ADAFRUIT_BMP280 = (): FootprintDef => moduleFootprint(
  'Adafruit_BMP280', 'Adafruit BMP280 breakout, 1×7 pins at 2.54 mm, 1.0 mm drill', 1.7, 1.0, [
    { first: 1, count: 7, x: 0, y: 0, dx: 2.54, dy: 0 },
  ]);
// Adafruit 1.3 inch OLED: eight pins along the top edge of the board, seen
// from the display side, so the board lies below the row. The library file's
// four mounting holes are not part of the pattern.
export const ADAFRUIT_SSD1306 = (): FootprintDef => moduleFootprint(
  'Adafruit_SSD1306', 'Adafruit 1.3 inch SSD1306 OLED, 1×8 pins at 2.54 mm, 1.0 mm drill', 1.7, 1.0, [
    { first: 1, count: 8, x: 0, y: 0, dx: 2.54, dy: 0 },
  ]);
// EastRising 0.91 inch OLED module: four pins at one end of a 12 × 38 mm
// board, which lies below the row.
export const ER_OLEDM091 = (): FootprintDef => moduleFootprint(
  'ER_OLEDM0.91_1x-I2C', 'EastRising ER-OLEDM0.91-1x-I2C OLED module, 1×4 pins at 2.54 mm, 1.0 mm drill', 1.7, 1.0, [
    { first: 1, count: 4, x: 0, y: 0, dx: 2.54, dy: 0 },
  ]);

// A pin may also be wired by its number on the part: “2” or “Pin2”.
const numbered = (n: number, ...names: string[]): string[] => [...names, String(n), `PIN${n}`];

// DHT11 and DHT22 (AM2302). Pin numbers and names: Aosong's “DHT11 User
// Manual”, Pin Assignment (1 VDD, 2 DATA, 3 NC, 4 GND) and its DHT22 data
// sheet (cdn.sparkfun.com/assets/f/7/d/9/c/DHT22.pdf: 1 VDD, 2 DATA, 3 NULL,
// 4 GND), and the KiCad symbols Sensor:DHT11 and Sensor:AM2302, which calls
// pin 2 SDA. VCC is what the Studio's own symbol calls pin 1. Pin 3 gets a pad
// and no net unless the design wires it.
export const DHT_PINS: Pinout = { 1: numbered(1, 'VDD', 'VCC'), 2: numbered(2, 'DATA', 'SDA'), 3: numbered(3, 'NC'), 4: numbered(4, 'GND') };

// Positive and Negative are the Studio's own symbol's names for the two pins.
export const BUZZER_PINS: Pinout = { 1: numbered(1, '+', 'POSITIVE', 'POS'), 2: numbered(2, '-', '−', 'NEGATIVE', 'NEG') };

/** A pattern whose pads are found by pin name. `part` = a component, not a board's headers. */
interface ModuleDef { board: string; fp: () => FootprintDef; pins: Pinout; hint: string; part?: boolean }

export const MODULES: ModuleDef[] = [
  { board: 'Arduino Uno R3', fp: ARDUINO_UNO_R3_SHIELD, pins: UNO_R3_PINS, hint: 'use D0 to D13, A0 to A5, 5V, 3V3, VIN, GND, AREF, IOREF, RESET, SDA or SCL' },
  { board: 'Arduino Nano', fp: ARDUINO_NANO, pins: NANO_PINS, hint: 'use D0 to D13, A0 to A7, 5V, 3V3, VIN, GND, AREF or RESET' },
  { board: 'ESP32-DevKitC V4', fp: ESP32_DEVKITC_V4, pins: DEVKITC_V4_PINS, hint: 'use GPIO numbers (GPIO4), 3V3, 5V, GND, EN, VP, VN, TX, RX, CMD or CLK' },
  { board: 'DOIT ESP32 DEVKIT V1 (30 pins)', fp: DOIT_DEVKIT_V1_30, pins: DOIT_DEVKIT_V1_PINS, hint: 'use the names printed on the board (D4, D34, VP, VN, TX0, RX0, TX2, RX2, EN, VIN, 3V3, GND) or GPIO numbers (GPIO4)' },
  { board: 'Adafruit BMP280 breakout', fp: ADAFRUIT_BMP280, pins: ADAFRUIT_BMP280_PINS, hint: 'use VIN, 3Vo, GND, SCK, SDO, SDI and CS (SCL is SCK, SDA is SDI)' },
  { board: 'Adafruit 1.3 inch SSD1306 OLED', fp: ADAFRUIT_SSD1306, pins: ADAFRUIT_SSD1306_PINS, hint: 'use Data, Clk, DC, Rst, CS, 3v3, Vin and GND (SDA is Data, SCL is Clk)' },
  { board: 'EastRising ER-OLEDM0.91-1x-I2C module', fp: ER_OLEDM091, pins: ER_OLEDM091_PINS, hint: 'use GND, VCC, SCL and SDA' },
];

export const NAMED_PARTS: ModuleDef[] = [
  { board: 'DHT11', fp: DHT11, pins: DHT_PINS, hint: 'use VCC, DATA, NC and GND, or the pin numbers 1 to 4', part: true },
  { board: 'DHT22', fp: AM2302, pins: DHT_PINS, hint: 'use VCC, DATA, NC and GND, or the pin numbers 1 to 4', part: true },
  { board: '12 mm buzzer', fp: BUZZER_12MM, pins: BUZZER_PINS, hint: 'use Positive and Negative, or + and −', part: true },
];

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

// ── Packages and boards the Footprint field can name ──────────────────────────────────────

const SEP = '[-_ ]?';
const DIP_RE = new RegExp(`^p?dip${SEP}(\\d+)(?:${SEP}(w?7\\.62(?:mm)?|300(?:mil)?|narrow|n|w?15\\.24(?:mm)?|600(?:mil)?|wide|w))?$`);
const SOIC_RE = new RegExp(`^so(?:ic)?${SEP}(\\d+)(?:${SEP}(?:n|narrow))?(?:_3\\.9x[\\d.]+mm(?:_p1\\.27mm)?)?$`);
const SOT23_RE = new RegExp(`^sot${SEP}23(?:${SEP}([356]))?$`);
const TO220_RE = new RegExp(`^to${SEP}220(?:${SEP}3)?(?:${SEP}vertical)?$`);
const TO92_RE = new RegExp(`^to${SEP}92(?:${SEP}3)?(?:${SEP}inline)?(?:${SEP}wide)?$`);

const FINE_RE = new RegExp(`^(tqfp|lqfp|qfn|tssop|ssop|msop)${SEP}(\\d+)(${SEP}1ep)?((?:[-_ ]+[a-z0-9.]+)*)$`);
const NUM = '(\\d+(?:\\.\\d+)?)';
const BODY_TOKEN = new RegExp(`^${NUM}x${NUM}(?:mm)?$`);
const EP_TOKEN = new RegExp(`^ep${NUM}(?:x${NUM})?(?:mm)?$`);
const PITCH_TOKEN = new RegExp(`^p${NUM}(?:mm)?$|^${NUM}mm$`);
const orList = (items: string[]): string => (items.length > 1 ? `${items.slice(0, -1).join(', ')} or ${items[items.length - 1]}` : items[0] || '');
const andList = (items: string[]): string => (items.length > 1 ? `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}` : items[0] || '');

interface PackageHit { fp: FootprintDef | null; name: string; why?: string }

/**
 * A fine-pitch package by the library's name, or by a shorter one (“LQFP48”,
 * “TQFP-32 7x7”, “QFN-32 5x5 EP3.1”) when that leaves exactly one file of the
 * library. A name that fits several is not resolved: `why` lists them.
 */
function fineNamed(t: string): PackageHit | null {
  const exact = FINE_PACKAGES.find((p) => p.name.toLowerCase() === t);
  if (exact) return { fp: fineFootprint(exact.name), name: exact.name };
  const gone = FINE_LEFT_OUT.find((p) => p.name.toLowerCase() === t);
  if (gone) return { fp: null, name: gone.name, why: `the Studio does not offer ${gone.name}: ${gone.why}` };
  const m = FINE_RE.exec(t.replace(/×/g, 'x'));
  if (!m) return null;
  const family = m[1].toUpperCase() as FineFamily;
  const pins = Number(m[2]);
  const short = `${family}-${pins}`;
  if (m[3] && family !== 'QFN') return { fp: null, name: short, why: `the Studio has no ${family} pattern with an exposed pad` };
  let body: [number, number] | null = null;
  let pitch: number | null = null;
  let ep: [number, number] | null = null;
  for (const token of m[4].split(/[-_ ]+/).filter(Boolean)) {
    const b = BODY_TOKEN.exec(token);
    const e = EP_TOKEN.exec(token);
    const p = PITCH_TOKEN.exec(token);
    if (b) body = [Number(b[1]), Number(b[2])];
    else if (e) ep = [Number(e[1]), Number(e[2] ?? e[1])];
    else if (p) pitch = Number(p[1] ?? p[2]);
    else return null;
  }
  const same = (a: number, b: number): boolean => Math.abs(a - b) < 1e-9;
  type Size = Pick<FinePackage, 'family' | 'pins' | 'bodyW' | 'bodyL' | 'pitch' | 'ep'>;
  const fits = (k: Size): boolean => (!body || (same(k.bodyW, body[0]) && same(k.bodyL, body[1])))
    && (pitch === null || same(k.pitch, pitch))
    && (!ep || (!!k.ep && same(k.ep[0], ep[0]) && same(k.ep[1], ep[1])));
  const all = FINE_PACKAGES.filter((k) => k.family === family && k.pins === pins);
  const left = FINE_LEFT_OUT.map((o) => ({ ...o, ...fineParts(o.name) })).filter((k) => k.family === family && k.pins === pins);
  if (!all.length && !left.length) {
    const counts = [...new Set(FINE_PACKAGES.filter((k) => k.family === family).map((k) => k.pins))].sort((a, b) => a - b);
    return { fp: null, name: short, why: `the Studio has no ${short} pattern: its ${family} patterns have ${andList(counts.map(String))} pins` };
  }
  const match = all.filter(fits);
  // A left-out variant of a file the Studio has (…_PullBack) is not a second meaning of that file's name.
  const miss = left.filter((k) => fits(k) && !all.some((o) => k.name.startsWith(o.name)));
  if (match.length === 1 && !miss.length) return { fp: fineFootprint(match[0].name), name: match[0].name };
  const also = miss.length ? `. The library also has ${andList(miss.map((k) => k.name))}, which the Studio does not offer: ${miss[0].why}` : '';
  if (!match.length) {
    return {
      fp: null, name: short,
      why: miss.length
        ? `the Studio does not offer ${andList(miss.map((k) => k.name))}: ${miss[0].why}`
        : `the Studio has no ${short} of that size. It has ${andList(all.map((k) => k.name))}`,
    };
  }
  const sizes = [...new Set(match.map((k) => `${times(k.bodyW, k.bodyL)} mm at ${k.pitch} mm pitch`))];
  if (match.length > 6 && !body) {
    return {
      fp: null, name: short,
      why: `${short} is made ${andList(sizes)}, with exposed pads of several sizes. Set Footprint to the library name the part's data sheet leads to, such as ${match[0].name}; `
        + `“${short} ${match[0].bodyW}x${match[0].bodyL}” lists the ones the Studio has for that body`,
    };
  }
  return {
    fp: null, name: short,
    why: `“${short}” fits more than one package and the Studio does not choose between them. Set Footprint to ${orList(match.map((k) => k.name))}, ${match.length > 1 ? 'whichever' : 'if that is what'} the part's data sheet shows${also}`,
  };
}

/**
 * The IC package a Footprint field names. `fp` is null when the field names a
 * package of a family the Studio has, in a size it does not have or without
 * saying which of several it means; `why` then says so.
 */
export function packageNamed(text: string): PackageHit | null {
  const t = text.trim().toLowerCase();
  const fine = fineNamed(t);
  if (fine) return fine;
  let m = DIP_RE.exec(t);
  if (m) {
    const pins = Number(m[1]);
    // Above 28 pins only the 600 mil row spacing exists here; up to 28 the field has to ask for it.
    const wide = m[2] ? /^(w?15|600|wide|w$)/.test(m[2]) : pins > 28;
    return { fp: dipFootprint(pins, wide), name: `DIP-${pins}${wide ? ' (600 mil)' : ''}` };
  }
  m = SOIC_RE.exec(t);
  if (m) return { fp: soicFootprint(Number(m[1])), name: `SOIC-${m[1]}` };
  m = SOT23_RE.exec(t);
  if (m) return { fp: sot23Footprint(Number(m[1] || 3)), name: m[1] && m[1] !== '3' ? `SOT-23-${m[1]}` : 'SOT-23' };
  if (TO220_RE.test(t)) return { fp: TO220(), name: 'TO-220' };
  if (TO92_RE.test(t)) return { fp: TO92(), name: 'TO-92' };
  return null;
}

const squash = (text: string): string => text.toLowerCase().replace(/[^a-z0-9]/g, '');

const MODULE_NAMES: Array<[RegExp, ModuleDef]> = [
  [/^(arduino)?unor(ev)?3(shield)?$|^(arduino)?unoshield$/, MODULES[0]],
  [/^arduinonano(v3)?$/, MODULES[1]],
  [/^(espressif)?(esp32)?devkitc(v4)?$/, MODULES[2]],
  [/^(aosong)?dht11(55x120p254mm)?$/, NAMED_PARTS[0]],
  [/^(aosong|asair)?(dht22|am2302|dht22am2302)(p254mm)?(vertical)?$/, NAMED_PARTS[1]],
  [/^buzzer12x95(rm|p)76(mm)?$/, NAMED_PARTS[2]],
  // The pin count has to be said: “DOIT ESP32 DEVKIT V1” is also sold with 36 pins.
  [/^(doit)?esp32devkitv1(doit)?30(pin|pins)?$/, MODULES[3]],
  [/^adafruitbmp280(breakout)?$/, MODULES[4]],
  [/^adafruitssd1306(nomountingholes)?$/, MODULES[5]],
  [/^eroledm0911xi2c$/, MODULES[6]],
];
// A part number that is the maker's own name for one part names it as exactly
// as the Footprint field can: A000066 is Arduino's number for the Uno R3, and
// DHT11, DHT22 and AM2302 are Aosong's. The part catalog's rows carry these
// with a Footprint that names some other package (DIP-28, TO-92), so the
// part number is read before the Footprint is read as an IC package.
const MODULE_PART_NUMBERS: Record<string, ModuleDef> = {
  a000066: MODULES[0], dht11: NAMED_PARTS[0], dht22: NAMED_PARTS[1], am2302: NAMED_PARTS[1], dht22am2302: NAMED_PARTS[1],
};

/** The board or part a component names, by its Footprint field or by the maker's part number. */
export function moduleNamed(text: string, partNumber = ''): ModuleDef | null {
  const t = squash(text);
  const hit = MODULE_NAMES.find(([re]) => re.test(t));
  return hit ? hit[1] : MODULE_PART_NUMBERS[squash(partNumber)] || null;
}

// Parts the catalog lists that no single published pattern fits. Each is
// found by its catalog part number, or by its name when the Footprint field
// is empty, and keeps the stand-in header; the reason says what the user has
// to find out. `pins` is the header's pin order, pad 1 first.
//
// ESP32-DEVKIT-V1 is DOIT's name for its board. It is not in KiCad's Module
// library or in Espressif's library. Boards are sold under the name with 30
// pins and with 36 (a footprint of the 36-pin one:
// github.com/davidkleymann/doit-esp32-devkit-kicad), and the catalog row says
// DIP-38, so the part number picks nothing; the 30-pin pattern has to be
// asked for by name (ESP32-DEVKIT-V1-30).
//
// SSD1306 0.96 inch OLED modules: the four-pin header is sold as GND, VCC,
// SCL, SDA and as VCC, GND, SCL, SDA (a parts shop's wiring guide says so and
// to go by the markings: hobidevre.com/en/blog, “Using a 0.96-inch OLED
// Display with Arduino”). No maker's drawing of these unbranded modules was
// found, so there is no pattern for them; the two OLED boards the Studio has
// are other boards.
//
// BMP280: the part itself is a 2.0 × 2.5 mm LGA-8 whose pins are VDD, VDDIO,
// SCK, SDI, SDO, CSB and two GND (KiCad symbol Sensor_Pressure:BMP280, from
// Bosch's data sheet), not the six names the catalog gives, which are a
// breakout board's. Breakouts differ: Adafruit's has seven pins, Vin, 3Vo,
// GND, SCK, SDO, SDI, CS (learn.adafruit.com, “Adafruit BMP280 … Breakout”,
// Pinouts), and that one board has a pattern, by name.
//
// 12 mm buzzers: KiCad's Buzzer_Beeper library has Buzzer_12x9.5RM7.6 with
// the pins 7.6 mm apart and Buzzer_TDK_PS1240P02BT_D12.2mm_H6.5mm with them
// 5.0 mm apart.
const ORDER = (pins: string[]): string => `The header here has the pins in the Studio's order (${pins.join(', ')}), not the module's: check it against the module before soldering`;
const UNDECIDED: Array<{ partNumber: RegExp; name: RegExp; reason: (pins: string[], listed: boolean) => string }> = [
  {
    partNumber: /^esp32devkitv1$/, name: /esp32/i,
    reason: (_pins, listed) => (listed
      ? 'the Studio does not pick a land pattern for “ESP32-DEVKIT-V1”: it is not in the KiCad or Espressif footprint libraries, and boards are sold under that name with 30 and with 36 pins. Count the pins: for the 30-pin DOIT board (2×15 pins, rows 25.4 mm apart) set Footprint to ESP32-DEVKIT-V1-30; for Espressif’s ESP32-DevKitC V4 (2×19 pins) set it to ESP32-DevKitC-V4'
      : 'the Studio has no land pattern for this part until Footprint names the board: ESP32 dev boards differ by vendor in pin count and pin order. ESP32-DEVKIT-V1-30 is the 30-pin DOIT board, ESP32-DevKitC-V4 is Espressif’s 38-pin board'),
  },
  {
    partNumber: /^ssd1306$/, name: /ssd1306|oled/i,
    reason: (pins) => `SSD1306 OLED modules are sold with GND first and with VCC first, and this part names no one board. The Studio has two: Adafruit_SSD1306 (Adafruit’s 1.3 inch board, 8 pins) and ER_OLEDM0.91_1x-I2C (EastRising’s 0.91 inch module: GND, VCC, SCL, SDA); set Footprint to one of them only if that is the board. ${ORDER(pins)}`,
  },
  {
    partNumber: /^bmp280$/, name: /bmp280/i,
    reason: (pins) => `BMP280 breakout boards differ by maker in pin count and order, and this part names no one board. The Studio has one: Adafruit_BMP280 (Adafruit’s breakout, 7 pins: VIN, 3Vo, GND, SCK, SDO, SDI, CS); set Footprint to it only if that is the board, and name the pins as the board does. ${ORDER(pins)}`,
  },
  {
    partNumber: /^bz12mm$/, name: /buzzer/i,
    reason: (_pins, listed) => (listed
      ? 'a 12 mm buzzer may have its pins 7.6 mm or 5.0 mm apart, and “BZ-12MM” does not say which. Measure the part: if the pins are 7.6 mm apart, set Footprint to Buzzer_12x9.5RM7.6'
      : 'the Studio has no land pattern for this part until Footprint names it: Buzzer_12x9.5RM7.6 is a 12 mm buzzer with its pins 7.6 mm apart'),
  },
];

// boardOf keys a connection that names no pin as “~” and its net's number.
const PINLESS = /^~\d+$/;
// “+5V” is 5V and “~D3” is D3; a pin named just “+” keeps its name.
const pinKey = (pin: string): string => pin.toUpperCase().replace(/\s+/g, '').replace(/^[+~](?=.)/, '');
const listPins = (pins: string[]): string => pins.map((p) => `“${p}”`).join(', ');

/** Each wired pin onto the pad its name means, or the reason one of them has no pad. */
function namedPinMap(netPins: string[], fp: FootprintDef, module: ModuleDef): Map<string, number> | string {
  const { pins: pinout, board, hint } = module;
  if (netPins.some((p) => PINLESS.test(p))) return `a connection to it names no pin, so its pad on the ${board} is unknown`;
  const out = new Map<string, number>();
  const owner = new Map<number, string>();
  const unknown: string[] = [];
  for (const pin of netPins) {
    const key = pinKey(pin);
    const idx = fp.pads.findIndex((pad) => (pinout[pad.num] || []).includes(key));
    if (idx < 0) { unknown.push(pin); continue; }
    const other = owner.get(idx);
    if (other !== undefined) return `pins “${other}” and “${pin}” are the same pin of the ${board}`;
    owner.set(idx, pin);
    out.set(pin, idx);
  }
  if (unknown.length) {
    const one = unknown.length === 1;
    return module.part
      ? `${one ? 'pin' : 'pins'} ${listPins(unknown)} ${one ? 'is not a pin' : 'are not pins'} of the ${board}: ${hint}`
      : `${one ? 'pin' : 'pins'} ${listPins(unknown)} ${one ? 'is' : 'are'} not on the headers of the ${board}: ${hint}`;
  }
  return out;
}

const PIN_NUMBER = /^(?:pin[ _-]?)?0*(\d+)$/i;
// The exposed pad is part of the package, not of one chip's pinout, so it has a name here.
const EXPOSED_PAD = /^(?:ep|epad|(?:exposed|thermal)[ _-]?pad)$/i;

/** Pins named by number onto the pads of that number, or the reason that cannot be done. */
function numberedPinMap(netPins: string[], fp: FootprintDef, name: string): Map<string, number> | string {
  const count = fp.pads.length;
  if (netPins.some((p) => PINLESS.test(p))) return `a connection to it names no pin, so its pad on the ${name} package is unknown`;
  const out = new Map<string, number>();
  const owner = new Map<number, string>();
  const named: string[] = [];
  for (const pin of netPins) {
    const m = PIN_NUMBER.exec(pin.trim());
    const num = m ? String(Number(m[1])) : fp.exposed && EXPOSED_PAD.test(pin.trim()) ? fp.exposed : '';
    if (!num) { named.push(pin); continue; }
    const idx = fp.pads.findIndex((pad) => pad.num === num);
    if (idx < 0) return `pin “${pin}” is not one of the ${count} pads of ${name}`;
    const other = owner.get(idx);
    if (other !== undefined) return `pins “${other}” and “${pin}” are the same pad of ${name}`;
    owner.set(idx, pin);
    out.set(pin, idx);
  }
  if (named.length) {
    return `${named.length === 1 ? 'pin' : 'pins'} ${listPins(named)} ${named.length === 1 ? 'has a name' : 'have names'}, not a pad number, and the Studio has no pinout for this part: name the pins 1 to ${fp.exposed ? `${count - 1}, and the exposed pad ${count} or EP,` : count} to use ${name}`;
  }
  return out;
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
    // LED-5MM and LED-3MM are the lens diameters of the two through-hole LED patterns.
    const lens = family === 'led' ? (/^led[-_ ]?d?([35])(?:\.0)?\s*mm$/.exec(lower) || [])[1] : undefined;
    const through = lower === '' || /^(tht|th|through[- ]?hole|axial|radial|dip)$/.test(lower) || /\b(tht|axial|radial)\b/.test(lower) || !!lens;
    if (!map) return header([...declared, ...extra], `${netPins.length} pins on a two-pin part`);
    if (size) return { fp: chipFootprint(family, size), pinPad: map, reason: '', skip: '' };
    if (through) {
      const fp = family === 'resistor' || family === 'inductor' ? AXIAL_RESISTOR()
        : family === 'diode' ? AXIAL_DIODE()
        : family === 'led' ? (lens === '3' || /\b3\s*mm\b/.test(lower) ? LED_3MM() : LED_5MM())
        : (/\b5(\.0+)?\s*mm\b|p5/.test(lower) ? CAP_RADIAL_5MM() : CAP_RADIAL());
      return { fp, pinPad: map, reason: '', skip: '' };
    }
    return header(netPins.length ? [...netPins] : ['1', '2'], `the footprint “${text}” is not in the Studio's library`);
  }

  if (role === 'potentiometer') {
    const fp = /panel/.test(lower) ? POT_PANEL() : POT_TRIMMER();
    const map = aliasMap(netPins, fp, POT_ALIAS);
    if (map && (lower === '' || /^(tht|th|panel)$/.test(lower))) return { fp, pinPad: map, reason: '', skip: '' };
    return header([...declared, ...extra], map
      ? `the footprint “${text}” is not in the Studio's library, which has two potentiometers: a 3296W trimmer (leave Footprint empty) and a 16 mm panel potentiometer (set Footprint to Panel)`
      : 'more than three pins on a potentiometer');
  }

  if (role === 'switch') {
    const fp = TACTILE_6MM();
    const map = aliasMap(netPins, fp, BUTTON_ALIAS);
    // BTN-6MM and SW_PUSH_6mm both name the 6 mm tactile switch, as the library's file does.
    const named = /6\s*(x|×)\s*6|tact/.test(lower) || /^(btn|button|sw|switch)[-_ ]?(push[-_ ]?)?6(\.0)?\s*mm$/.test(lower);
    if (map && (lower === '' || /^(tht|th)$/.test(lower) || named)) return { fp, pinPad: map, reason: '', skip: '' };
    return header([...declared, ...extra], map ? `the footprint “${text}” is not in the Studio's library` : 'more than four pins on a switch');
  }

  const pins = [...declared, ...extra];
  // A real pattern needs every wired pin on a known pad. When one is not, the
  // part keeps the stand-in header and the reason says which pin and why.
  const stand = (reason: string): FootprintChoice => (pins.length
    ? header(pins, reason)
    : { fp: null, pinPad: new Map(), reason, skip: 'no-pins' });

  // A dev board, sensor or buzzer named by the Footprint field, or by the maker's part number.
  const partNumber = String(c.partNumber || '');
  const module = moduleNamed(text, partNumber);
  if (module) {
    const fp = module.fp();
    const map = namedPinMap(netPins, fp, module);
    return typeof map === 'string' ? stand(map) : { fp, pinPad: map, reason: '', skip: '' };
  }

  // An IC package named by the Footprint field. Its pad numbers are the
  // package's pin numbers, so only pins named by number can be placed. A
  // catalog part with no single pattern says so, unless the Footprint field
  // has been set to a package the Studio has.
  const pkg = packageNamed(text);
  const listed = UNDECIDED.find((u) => u.partNumber.test(squash(partNumber)));
  if (listed && !(pkg && pkg.fp)) return stand(listed.reason(pins, true));
  if (pkg) {
    if (!pkg.fp) return stand(pkg.why || `the Studio has no ${pkg.name} pattern (it has ${PACKAGE_SIZES})`);
    const map = numberedPinMap(netPins, pkg.fp, pkg.name);
    return typeof map === 'string' ? stand(map) : { fp: pkg.fp, pinPad: map, reason: '', skip: '' };
  }

  if (!pins.length) return { fp: null, pinPad: new Map(), reason: 'no pin of this part is on a net, so its pins are unknown', skip: 'no-pins' };
  if (text) return header(pins, `the footprint “${text}” is not in the Studio's library`);
  // No board is named. Dev boards differ by vendor, so the name alone picks nothing.
  const name = String(c.name || '');
  const known = UNDECIDED.find((u) => u.name.test(name));
  if (known) return header(pins, known.reason(pins, false));
  if (/arduino\s*uno/i.test(name)) return header(pins, 'the Studio has no land pattern for this part until Footprint names the board: Arduino_UNO_R3_Shield is the Uno R3 seen from a shield');
  if (/arduino\s*nano/i.test(name)) return header(pins, 'the Studio has no land pattern for this part until Footprint names the board: Arduino_Nano is the Nano plugged in from above');
  // A DHT11 or DHT22 on a three-pin carrier board is a different part from the bare sensor.
  const dht = /dht\s*-?(11|22)|am2302/i.exec(name);
  if (dht) {
    const sensor = dht[1] === '11' ? 'DHT11' : 'DHT22';
    return header(pins, `the Studio has no land pattern for this part until Footprint names it: ${sensor} is the bare four-pin sensor, not a three-pin ${sensor} board`);
  }
  return header(pins, 'the Studio has no land pattern for this part');
}

const PACKAGE_SIZES = `DIP-${DIP_NARROW.join('/')}, DIP-${DIP_WIDE.join('/')} at 600 mil, SOIC-${SOIC_PINS.join('/')}, SOT-23, SOT-23-5, SOT-23-6, and TQFP, LQFP, QFN, TSSOP, SSOP and MSOP packages by their library names`;
