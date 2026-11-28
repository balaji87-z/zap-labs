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
//   DHT11, DHT22   Sensor Aosong_DHT11_5.5x12.0_P2.54mm, ASAIR_AM2302_P2.54mm_Vertical
//   buzzer         Buzzer_Beeper Buzzer_12x9.5RM7.6
//   Arduino        Module Arduino_UNO_R3 (mirrored, see below), Arduino_Nano
//   ESP32-DevKitC  Espressif's own library, github.com/espressif/kicad-libraries,
//                  Espressif.pretty/ESP32-DevKitC (pin positions only)
//
// Pads are rectangles and circles only, because the copper check and the
// Gerber apertures are exact for those two shapes. A KiCad rounded rectangle
// becomes the rectangle of the same extents (its flat edges, which are what
// face the next pad, do not move). A KiCad oval becomes the circle of its
// smaller extent, which lies inside the oval.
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

/**
 * The IC package a Footprint field names. `fp` is null when the field names a
 * package of a family the Studio has, in a size it does not have.
 */
export function packageNamed(text: string): { fp: FootprintDef | null; name: string } | null {
  const t = text.trim().toLowerCase();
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
// ESP32-DEVKIT-V1 is the DOIT board. It is not in KiCad's Module library or
// in Espressif's library, where the Studio's board patterns come from.
//
// SSD1306 0.96 inch OLED modules: the four-pin header is sold as GND, VCC,
// SCL, SDA and as VCC, GND, SCL, SDA (a parts shop's wiring guide says so and
// to go by the markings: hobidevre.com/en/blog, “Using a 0.96-inch OLED
// Display with Arduino”).
//
// BMP280: the part itself is a 2.0 × 2.5 mm LGA-8 whose pins are VDD, VDDIO,
// SCK, SDI, SDO, CSB and two GND (KiCad symbol Sensor_Pressure:BMP280, from
// Bosch's data sheet), not the six names the catalog gives, which are a
// breakout board's. Breakouts differ: Adafruit's has seven pins, Vin, 3Vo,
// GND, SCK, SDO, SDI, CS (learn.adafruit.com, “Adafruit BMP280 … Breakout”,
// Pinouts).
//
// 12 mm buzzers: KiCad's Buzzer_Beeper library has Buzzer_12x9.5RM7.6 with
// the pins 7.6 mm apart and Buzzer_TDK_PS1240P02BT_D12.2mm_H6.5mm with them
// 5.0 mm apart.
const ORDER = (pins: string[]): string => `The header here has the pins in the Studio's order (${pins.join(', ')}), not the module's: check it against the module before soldering`;
const UNDECIDED: Array<{ partNumber: RegExp; name: RegExp; reason: (pins: string[], listed: boolean) => string }> = [
  {
    partNumber: /^esp32devkitv1$/, name: /esp32/i,
    reason: (_pins, listed) => (listed
      ? 'the Studio has no land pattern for the ESP32-DEVKIT-V1: it is not in the KiCad or Espressif footprint libraries, and ESP32 dev boards differ by vendor in pin count and pin order. If the board is Espressif’s ESP32-DevKitC V4 (2×19 pins), set Footprint to ESP32-DevKitC-V4'
      : 'the Studio has no land pattern for this part: ESP32 dev boards differ by vendor. If it is Espressif’s ESP32-DevKitC V4, set Footprint to ESP32-DevKitC-V4'),
  },
  {
    partNumber: /^ssd1306$/, name: /ssd1306|oled/i,
    reason: (pins) => `SSD1306 OLED modules are sold with GND first and with VCC first, and this part names no one board. ${ORDER(pins)}`,
  },
  {
    partNumber: /^bmp280$/, name: /bmp280/i,
    reason: (pins) => `BMP280 breakout boards differ by maker in pin count and order, and this part names no one board. ${ORDER(pins)}`,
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

/** Pins named by number onto the pads of that number, or the reason that cannot be done. */
function numberedPinMap(netPins: string[], fp: FootprintDef, name: string): Map<string, number> | string {
  const count = fp.pads.length;
  if (netPins.some((p) => PINLESS.test(p))) return `a connection to it names no pin, so its pad on the ${name} package is unknown`;
  const out = new Map<string, number>();
  const owner = new Map<number, string>();
  const named: string[] = [];
  for (const pin of netPins) {
    const m = PIN_NUMBER.exec(pin.trim());
    if (!m) { named.push(pin); continue; }
    const idx = fp.pads.findIndex((pad) => pad.num === String(Number(m[1])));
    if (idx < 0) return `pin “${pin}” is not one of the ${count} pads of ${name}`;
    const other = owner.get(idx);
    if (other !== undefined) return `pins “${other}” and “${pin}” are the same pad of ${name}`;
    owner.set(idx, pin);
    out.set(pin, idx);
  }
  if (named.length) {
    return `${named.length === 1 ? 'pin' : 'pins'} ${listPins(named)} ${named.length === 1 ? 'has a name' : 'have names'}, not a pad number, and the Studio has no pinout for this part: name the pins 1 to ${count} to use ${name}`;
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
    if (!pkg.fp) return stand(`the Studio has no ${pkg.name} pattern (it has ${PACKAGE_SIZES})`);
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

const PACKAGE_SIZES = `DIP-${DIP_NARROW.join('/')}, DIP-${DIP_WIDE.join('/')} at 600 mil, SOIC-${SOIC_PINS.join('/')}, SOT-23, SOT-23-5, SOT-23-6`;
