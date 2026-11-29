// Boards the P18 fabrication tests share: the unit tests, the independent
// reader check (scripts/studio-p18-fab-verify.mjs) and the browser harness
// (scripts/studio-p18-fab-export-verify.js) all build from these, so a file
// one of them checks is the file the others check.
import type { Design } from '../src/canvas/model.ts';

type Conn = [string, string?];
const net = (id: string, name: string, conns: Conn[]) => ({
  id, name, connections: conns.map(([componentId, pinId]) => (pinId ? { componentId, pinId } : { componentId })),
});

/** An Uno pin through a 0603 resistor into an 0805 LED: the smallest real board. */
export const blink = (): Design => ({
  components: [
    { id: 'u1', type: 'module', name: 'Arduino Uno', x: 120, y: 200 },
    { id: 'r1', type: 'resistor', name: 'Resistor', value: '220', footprint: '0603', x: 360, y: 200 },
    { id: 'd1', type: 'led', name: 'LED', value: 'red', footprint: '0805', x: 560, y: 200 },
    { id: 'g1', type: 'generic', name: 'GND', x: 560, y: 380 },
  ],
  nets: [
    net('sig', 'D13', [['u1', 'D13'], ['r1', 'Pin1']]),
    net('led', 'LEDA', [['r1', 'Pin2'], ['d1', 'Anode']]),
    net('gnd', 'GND', [['g1', 'GND'], ['d1', 'Cathode'], ['u1', 'GND']]),
  ],
  wires: [], texts: [],
});

/** One of every footprint family the Studio has, on a 5 V supply. */
export const mixed = (): Design => ({
  components: [
    { id: 'v1', type: 'supply', name: 'DC source', value: '5V', x: 80, y: 40 },
    { id: 'g1', type: 'generic', name: 'GND', x: 80, y: 600 },
    { id: 'u1', type: 'module', name: 'Arduino Uno', x: 80, y: 300 },
    { id: 'r1', type: 'resistor', name: 'Resistor', value: '10k', footprint: '0402', x: 300, y: 60 },
    { id: 'r2', type: 'resistor', name: 'Resistor', value: '4.7k', footprint: '0603', x: 300, y: 140 },
    { id: 'c1', type: 'capacitor', name: 'Capacitor', value: '100nF', footprint: '0805', x: 300, y: 220 },
    { id: 'c2', type: 'capacitor', name: 'Capacitor', value: '10µF', footprint: '1206', x: 300, y: 300 },
    { id: 'l1', type: 'inductor', name: 'Inductor', value: '10µH', footprint: '0805', x: 300, y: 380 },
    { id: 'r3', type: 'resistor', name: 'Resistor', value: '330', footprint: 'THT', x: 520, y: 60 },
    { id: 'd1', type: 'led', name: 'LED', value: 'green', footprint: 'THT', x: 520, y: 140 },
    { id: 'd2', type: 'diode', name: 'Diode', value: '1N4007', x: 520, y: 220 },
    { id: 'c3', type: 'capacitor', name: 'Capacitor', value: '100µF', footprint: 'THT', x: 520, y: 300 },
    { id: 's1', type: 'button', name: 'Button', x: 520, y: 380 },
    { id: 'p1', type: 'potentiometer', name: 'Potentiometer', value: '10k', footprint: 'THT', x: 740, y: 60 },
    { id: 't1', type: 'dht22', name: 'DHT22', x: 740, y: 200 },
  ],
  nets: [
    net('vcc', 'VCC', [['v1', 'VCC'], ['u1', '5V'], ['r1', 'Pin1'], ['c1', 'Pin1'], ['c2', 'Positive'], ['p1', 'Pin1'], ['t1', 'VCC'], ['c3', 'Positive'], ['d2', 'Anode']]),
    net('gnd', 'GND', [['g1', 'GND'], ['u1', 'GND'], ['c1', 'Pin2'], ['c2', 'Negative'], ['p1', 'Pin3'], ['t1', 'GND'], ['c3', 'Negative'], ['d1', 'Cathode'], ['s1', 'Pin2']]),
    net('data', 'DATA', [['u1', 'D2'], ['t1', 'DATA'], ['r1', 'Pin2']]),
    net('ledr', 'LEDR', [['u1', 'D9'], ['r3', 'Pin1']]),
    net('leda', 'LEDA', [['r3', 'Pin2'], ['d1', 'Anode']]),
    net('btn', 'BTN', [['u1', 'D4'], ['s1', 'Pin1'], ['r2', 'Pin1']]),
    net('pull', 'PULL', [['r2', 'Pin2'], ['l1', 'Pin1']]),
    net('filt', 'FILT', [['l1', 'Pin2'], ['d2', 'Cathode']]),
    net('wiper', 'WIPER', [['p1', 'Wiper'], ['u1', 'A0']]),
  ],
  wires: [], texts: [],
});

/** Two twelve-pin headers wired pin 1 to pin 12, 2 to 11, …: every net crosses every other. */
export function crossed(pins = 12): Design {
  const names = Array.from({ length: pins }, (_, i) => `P${i + 1}`);
  return {
    components: [
      { id: 'a', type: 'generic', name: 'Connector A', x: 100, y: 100 },
      { id: 'b', type: 'generic', name: 'Connector B', x: 100, y: 300 },
    ],
    nets: names.map((n, i) => net(`n${i}`, `N${i + 1}`, [['a', n], ['b', names[pins - 1 - i]]])),
    wires: [], texts: [],
    pcb: { a: { x: 20, y: 10 }, b: { x: 20, y: 22 } },
  } as Design;
}

/**
 * A resistor caged by through-hole header pins 2.54 mm apart. Its net must keep
 * 0.5 mm from other copper (a rule), so no track fits between the pins on
 * either layer: one connection cannot be routed, and nothing is too close.
 */
export function caged(): Design {
  const pinsOf = (id: string, n: number) => Array.from({ length: n }, (_, i) => net(`${id}-${i}`, `${id.toUpperCase()}${i + 1}`, [[id, `P${i + 1}`]]));
  return {
    components: [
      { id: 'top', type: 'generic', name: 'Header top', x: 100, y: 40 },
      { id: 'bot', type: 'generic', name: 'Header bottom', x: 100, y: 400 },
      { id: 'lef', type: 'generic', name: 'Header left', x: 40, y: 200 },
      { id: 'rig', type: 'generic', name: 'Header right', x: 400, y: 200 },
      { id: 'r1', type: 'resistor', name: 'Resistor', value: '1k', footprint: '0603', x: 200, y: 200 },
      { id: 'r2', type: 'resistor', name: 'Resistor', value: '1k', footprint: '0603', x: 600, y: 200 },
    ],
    nets: [
      ...pinsOf('top', 7), ...pinsOf('bot', 7), ...pinsOf('lef', 5), ...pinsOf('rig', 5),
      net('sig', 'SIG', [['r1', 'Pin1'], ['r2', 'Pin1']]),
      net('ret', 'RET', [['r1', 'Pin2'], ['r2', 'Pin2']]),
    ],
    wires: [], texts: [],
    meta: { rules: { rules: [
      { id: 'k1', sel: 'net == "SIG"', prop: 'clearance', mm: 0.5 },
      { id: 'k2', sel: 'net == "RET"', prop: 'clearance', mm: 0.5 },
    ] } },
    pcb: {
      top: { x: 30, y: 22.38 }, bot: { x: 30, y: 37.62 },
      lef: { x: 22.38, y: 30, rot: 90 }, rig: { x: 37.62, y: 30, rot: 90 },
      r1: { x: 30, y: 30 }, r2: { x: 50, y: 30 },
    },
  } as Design;
}

/** Two resistors dragged too close: pads of different nets end up 0.1 mm apart. */
export function overlapped(): Design {
  return {
    components: [
      { id: 'r1', type: 'resistor', name: 'Resistor', value: '1k', footprint: '0805', x: 200, y: 200 },
      { id: 'r2', type: 'resistor', name: 'Resistor', value: '2k', footprint: '0805', x: 400, y: 200 },
    ],
    nets: [
      net('a', 'A', [['r1', 'Pin1']]),
      net('b', 'B', [['r1', 'Pin2'], ['r2', 'Pin2']]),
      net('c', 'C', [['r2', 'Pin1']]),
    ],
    wires: [], texts: [],
    // R1's pad 2 ends at 11.425; R2's pad 1 starts at 11.525.
    pcb: { r1: { x: 10, y: 10 }, r2: { x: 12.95, y: 10 } },
  } as Design;
}

export const FIXTURES: Record<string, () => Design> = { blink, mixed, crossed, caged, overlapped };

// ── P19: IC packages and module header layouts ───────────────────────────────
// Kept out of FIXTURES: the P18 harnesses count the copper of the boards above.

/** An NE555 astable in SOIC-8, pins named by number, driving an 0805 LED. */
export const soicTimer = (): Design => ({
  components: [
    { id: 'v1', type: 'supply', name: 'DC source', value: '5V', x: 60, y: 60 },
    { id: 'g1', type: 'generic', name: 'GND', x: 60, y: 400 },
    { id: 'u1', type: 'ic', name: 'NE555', footprint: 'SOIC-8', x: 300, y: 200 },
    { id: 'r1', type: 'resistor', name: 'Resistor', value: '10k', footprint: '0603', x: 180, y: 100 },
    { id: 'r2', type: 'resistor', name: 'Resistor', value: '47k', footprint: '0603', x: 180, y: 180 },
    { id: 'c1', type: 'capacitor', name: 'Capacitor', value: '10µF', footprint: '0805', x: 180, y: 300 },
    { id: 'c2', type: 'capacitor', name: 'Capacitor', value: '10nF', footprint: '0603', x: 420, y: 300 },
    { id: 'r3', type: 'resistor', name: 'Resistor', value: '330', footprint: '0603', x: 440, y: 160 },
    { id: 'd1', type: 'led', name: 'LED', value: 'red', footprint: '0805', x: 560, y: 160 },
  ],
  nets: [
    net('vcc', 'VCC', [['v1', 'VCC'], ['u1', '8'], ['u1', '4'], ['r1', 'Pin1']]),
    net('gnd', 'GND', [['g1', 'GND'], ['u1', '1'], ['c1', 'Negative'], ['c2', 'Pin2'], ['d1', 'Cathode']]),
    net('dis', 'DIS', [['u1', '7'], ['r1', 'Pin2'], ['r2', 'Pin1']]),
    net('thr', 'THR', [['u1', '6'], ['u1', '2'], ['r2', 'Pin2'], ['c1', 'Positive']]),
    net('cv', 'CV', [['u1', '5'], ['c2', 'Pin1']]),
    net('out', 'OUT', [['u1', '3'], ['r3', 'Pin1']]),
    net('led', 'LEDA', [['r3', 'Pin2'], ['d1', 'Anode']]),
  ],
  wires: [], texts: [],
});

/** The same astable in DIP-8 with through-hole parts, and a SOT-23 and a TO-220 on the output. */
export const dipTimer = (): Design => ({
  components: [
    { id: 'v1', type: 'supply', name: 'DC source', value: '9V', x: 60, y: 60 },
    { id: 'g1', type: 'generic', name: 'GND', x: 60, y: 400 },
    { id: 'u1', type: 'ic', name: 'NE555', footprint: 'DIP-8', x: 300, y: 200 },
    { id: 'r1', type: 'resistor', name: 'Resistor', value: '10k', footprint: 'THT', x: 180, y: 100 },
    { id: 'r2', type: 'resistor', name: 'Resistor', value: '47k', footprint: 'THT', x: 180, y: 180 },
    { id: 'c1', type: 'capacitor', name: 'Capacitor', value: '10µF', footprint: 'THT', x: 180, y: 300 },
    { id: 'q1', type: 'ic', name: 'Transistor', footprint: 'SOT-23', x: 440, y: 160 },
    { id: 'q2', type: 'ic', name: 'Power transistor', footprint: 'TO-220', x: 560, y: 160 },
    { id: 'q3', type: 'ic', name: 'Transistor', footprint: 'TO-92', x: 560, y: 300 },
    { id: 'r3', type: 'resistor', name: 'Resistor', value: '1k', footprint: '0603', x: 440, y: 300 },
  ],
  nets: [
    net('vcc', 'VCC', [['v1', 'VCC'], ['u1', '8'], ['u1', '4'], ['r1', 'Pin1'], ['q2', '1']]),
    net('gnd', 'GND', [['g1', 'GND'], ['u1', '1'], ['c1', 'Negative'], ['q1', '2'], ['q2', '2'], ['q3', '3']]),
    net('dis', 'DIS', [['u1', '7'], ['r1', 'Pin2'], ['r2', 'Pin1']]),
    net('thr', 'THR', [['u1', '6'], ['u1', '2'], ['r2', 'Pin2'], ['c1', 'Positive']]),
    net('out', 'OUT', [['u1', '3'], ['r3', 'Pin1']]),
    net('base', 'BASE', [['r3', 'Pin2'], ['q1', '1'], ['q3', '2']]),
    net('load', 'LOAD', [['q1', '3'], ['q2', '3'], ['q3', '1']]),
  ],
  wires: [], texts: [],
});

/** An Uno R3 shield: a button on D2, an LED on D13 and a trimmer on A0, placed between the headers. */
export const unoShield = (): Design => ({
  components: [
    { id: 'u1', type: 'module', name: 'Arduino Uno', footprint: 'Arduino_UNO_R3_Shield', x: 120, y: 200 },
    { id: 'r1', type: 'resistor', name: 'Resistor', value: '220', footprint: '0603', x: 360, y: 120 },
    { id: 'd1', type: 'led', name: 'LED', value: 'red', footprint: '0805', x: 480, y: 120 },
    { id: 's1', type: 'button', name: 'Button', x: 360, y: 240 },
    { id: 'r2', type: 'resistor', name: 'Resistor', value: '10k', footprint: '0603', x: 480, y: 240 },
    { id: 'p1', type: 'potentiometer', name: 'Potentiometer', value: '10k', footprint: 'THT', x: 360, y: 360 },
    { id: 'g1', type: 'generic', name: 'GND', x: 560, y: 380 },
  ],
  nets: [
    net('sig', 'D13', [['u1', 'D13'], ['r1', 'Pin1']]),
    net('led', 'LEDA', [['r1', 'Pin2'], ['d1', 'Anode']]),
    net('btn', 'BTN', [['u1', 'D2'], ['s1', 'Pin1'], ['r2', 'Pin1']]),
    net('vcc', '5V', [['u1', '5V'], ['r2', 'Pin2'], ['p1', 'Pin1']]),
    net('wiper', 'WIPER', [['u1', 'A0'], ['p1', 'Wiper']]),
    net('gnd', 'GND', [['g1', 'GND'], ['u1', 'GND'], ['d1', 'Cathode'], ['s1', 'Pin2'], ['p1', 'Pin3']]),
  ],
  wires: [], texts: [],
  // The Uno pattern's centre, and the parts in the free board between its header rows.
  pcb: { u1: { x: 40, y: 40 }, r1: { x: 30, y: 28 }, d1: { x: 36, y: 28 }, s1: { x: 50, y: 34 }, r2: { x: 50, y: 42 }, p1: { x: 36, y: 50 } },
} as Design);

/** An Arduino Nano and an ESP32-DevKitC V4 in their sockets, joined by a serial link through two resistors. */
export const carrier = (): Design => ({
  components: [
    { id: 'a1', type: 'module', name: 'Arduino Nano', footprint: 'Arduino_Nano', x: 120, y: 200 },
    { id: 'e1', type: 'module', name: 'ESP32 Dev Board', footprint: 'ESP32-DevKitC-V4', x: 420, y: 200 },
    { id: 'r1', type: 'resistor', name: 'Resistor', value: '1k', footprint: '0603', x: 280, y: 160 },
    { id: 'r2', type: 'resistor', name: 'Resistor', value: '2k', footprint: '0603', x: 280, y: 240 },
    { id: 'g1', type: 'generic', name: 'GND', x: 280, y: 380 },
  ],
  nets: [
    net('tx', 'NANO_TX', [['a1', 'D1'], ['r1', 'Pin1']]),
    net('div', 'ESP_RX', [['r1', 'Pin2'], ['r2', 'Pin1'], ['e1', 'GPIO16']]),
    net('rx', 'NANO_RX', [['a1', 'D0'], ['e1', 'GPIO17']]),
    net('vcc', '5V', [['a1', '5V'], ['e1', '5V']]),
    net('gnd', 'GND', [['g1', 'GND'], ['a1', 'GND'], ['e1', 'GND'], ['r2', 'Pin2']]),
  ],
  wires: [], texts: [],
});

/**
 * Parts as the Library drops them from the catalog, each with the catalog's
 * own Footprint text and part number, round an Uno. The buzzer's Footprint is
 * the one thing set by hand: the catalog's “BZ-12MM” does not give a pin spacing.
 */
export const catalogKit = (): Design => ({
  components: [
    { id: 'u1', type: 'module', name: 'Arduino Uno', footprint: 'DIP-28', partNumber: 'A000066', x: 120, y: 200 },
    { id: 't1', type: 'generic', name: 'DHT22', footprint: 'TO-92', partNumber: 'DHT22/AM2302', x: 360, y: 60 },
    { id: 't2', type: 'generic', name: 'DHT11', footprint: 'TO-92', partNumber: 'DHT11', x: 480, y: 60 },
    { id: 'r1', type: 'resistor', name: 'Resistor', footprint: 'AXIAL-0.4', partNumber: 'R-1/4W', x: 360, y: 160 },
    { id: 'd1', type: 'led', name: 'LED', value: 'red', footprint: 'LED-5MM', partNumber: 'LED-5MM', x: 480, y: 160 },
    { id: 's1', type: 'generic', name: 'Push Button', footprint: 'BTN-6MM', partNumber: 'BTN-6MM', x: 360, y: 260 },
    { id: 'c1', type: 'capacitor', name: 'Capacitor', value: '100µF', footprint: 'RADIAL-5MM', partNumber: 'C-100UF', x: 480, y: 260 },
    { id: 'b1', type: 'generic', name: 'Buzzer', footprint: 'Buzzer_12x9.5RM7.6', partNumber: 'BZ-12MM', x: 360, y: 360 },
    { id: 'g1', type: 'generic', name: 'GND', footprint: 'RAIL', partNumber: 'GND-RAIL', x: 560, y: 380 },
  ],
  nets: [
    net('vcc', '5V', [['u1', '5V'], ['t1', 'VCC'], ['t2', 'VCC'], ['c1', 'Positive']]),
    net('gnd', 'GND', [['g1', 'GND'], ['u1', 'GND'], ['t1', 'GND'], ['t2', 'GND'], ['c1', 'Negative'], ['d1', 'Cathode'], ['s1', 'Pin2'], ['b1', 'Negative']]),
    net('rh1', 'DHT22', [['u1', 'D4'], ['t1', 'DATA']]),
    net('rh2', 'DHT11', [['u1', 'D5'], ['t2', 'DATA']]),
    net('sig', 'D13', [['u1', 'D13'], ['r1', 'Pin1']]),
    net('led', 'LEDA', [['r1', 'Pin2'], ['d1', 'Anode']]),
    net('btn', 'BTN', [['u1', 'D2'], ['s1', 'Pin1']]),
    net('buz', 'BUZ', [['u1', 'D9'], ['b1', 'Positive']]),
  ],
  wires: [], texts: [],
});

export const P19_FIXTURES: Record<string, () => Design> = { soicTimer, dipTimer, unoShield, carrier, catalogKit };

/**
 * Four parts packed 0.5 mm apart. Routed shortest first, the two tracks that
 * leave D1 shut GND's way to the header; it is routed only when one of them is
 * taken up and laid again around it.
 */
export const boxed = (): Design => ({
  components: [
    { id: 'u1', type: 'module', name: 'Arduino Uno', x: 0, y: 0 },
    { id: 'd1', type: 'led', name: 'LED', footprint: '0805', x: 100, y: 0 },
    { id: 'd2', type: 'led', name: 'LED', footprint: '0805', x: 200, y: 0 },
    { id: 'p1', type: 'potentiometer', name: 'Potentiometer', footprint: 'THT', x: 300, y: 0 },
  ],
  nets: [
    net('n0', 'N0', [['u1', 'D2'], ['u1', 'D4'], ['d2', 'Anode']]),
    net('n1', 'N1', [['p1', 'Wiper'], ['u1', 'D3'], ['d2', 'Cathode'], ['u1', 'D5'], ['p1', 'Pin1']]),
    net('n2', 'N2', [['u1', '5V'], ['u1', 'A1'], ['d1', 'Cathode']]),
    net('n3', 'N3', [['u1', 'GND'], ['d1', 'Anode']]),
    net('n4', 'N4', [['u1', 'A0']]),
  ],
  wires: [], texts: [],
  meta: { rules: { rules: [
    { id: 'a', sel: 'net == "N0"', prop: 'width', mm: 0.6 },
    { id: 'b', sel: 'net == "N1"', prop: 'clearance', mm: 0.4 },
  ] } },
  pcb: { u1: { x: 11.5, y: 1.5 }, d1: { x: 25.5, y: 1 }, d2: { x: 29.5, y: 1 }, p1: { x: 5, y: 6 } },
} as Design);

/** A board with the ground pour switched on. */
export const poured = (make: () => Design) => (): Design => ({ ...make(), fab: { pour: true } } as Design);

/**
 * blink with D13 drawn by hand: off R1's pad on the top layer, a via, and back
 * to the header on the bottom layer. The autorouter routes the other two nets.
 */
export const byHand = (): Design => ({
  ...blink(),
  fab: {
    tracks: [
      { id: 't1', net: 'sig', layer: 0, width: 0.25, pts: [{ x: 16.77, y: 1.52 }, { x: 16.75, y: 4 }], route: 'r1' },
      { id: 't2', net: 'sig', layer: 1, width: 0.25, pts: [{ x: 16.75, y: 4 }, { x: 19.25, y: 4 }, { x: 6.6, y: 1.52 }], route: 'r1' },
    ],
    vias: [{ id: 'v1', net: 'sig', x: 16.75, y: 4, d: 0.8, drill: 0.4, route: 'r1' }],
  },
} as Design);

export const P20_FIXTURES: Record<string, () => Design> = {
  boxed, byHand,
  blinkPour: poured(blink), mixedPour: poured(mixed), soicTimerPour: poured(soicTimer),
  dipTimerPour: poured(dipTimer), unoShieldPour: poured(unoShield), carrierPour: poured(carrier),
};

/**
 * mixed with every part's place stored and ten of them turned, at all three
 * quarter turns: what a rotation means in a file is only tested by a board
 * that has some.
 */
export const turned = (): Design => ({
  ...mixed(),
  pcb: {
    v1: { x: 3, y: 1.5 }, u1: { x: 22.5, y: 1.5, rot: 180 }, r1: { x: 41, y: 1.5, rot: 90 }, r2: { x: 51.5, y: 1.5 }, c1: { x: 62.5, y: 1.5 },
    c2: { x: 2.5, y: 13, rot: 180 }, l1: { x: 14.5, y: 13, rot: 270 }, r3: { x: 30, y: 13 }, d1: { x: 47, y: 13, rot: 90 }, d2: { x: 64.5, y: 13, rot: 180 },
    c3: { x: 3, y: 26, rot: 270 }, s1: { x: 18, y: 26, rot: 90 }, p1: { x: 35.5, y: 26, rot: 270 }, t1: { x: 54, y: 26, rot: 90 },
  },
} as Design);

/**
 * Three LEDs off an Uno with what a parts list knows about them. R1 and R3 are
 * one part number from one manufacturer; R2 has their value and package and
 * another maker's number. D1 has a part number and no manufacturer, D2 a
 * manufacturer and no part number, D3 neither.
 */
export const sourced = (): Design => ({
  components: [
    { id: 'u1', type: 'module', name: 'Arduino Uno', partNumber: 'A000066', manufacturer: 'Arduino', x: 120, y: 200 },
    { id: 'r1', type: 'resistor', name: 'Resistor', value: '220', footprint: '0603', partNumber: 'RC0603FR-07220RL', manufacturer: 'Yageo', x: 360, y: 100 },
    { id: 'r2', type: 'resistor', name: 'Resistor', value: '220', footprint: '0603', partNumber: 'CRCW0603220RFKEA', manufacturer: 'Vishay', x: 360, y: 200 },
    { id: 'r3', type: 'resistor', name: 'Resistor', value: '220', footprint: '0603', partNumber: 'RC0603FR-07220RL', manufacturer: 'Yageo', x: 360, y: 300 },
    { id: 'd1', type: 'led', name: 'LED', value: 'red', footprint: '0805', partNumber: 'LTST-C170KRKT', x: 560, y: 100 },
    { id: 'd2', type: 'led', name: 'LED', value: 'red', footprint: '0805', manufacturer: 'Kingbright', x: 560, y: 200 },
    { id: 'd3', type: 'led', name: 'LED', value: 'red', footprint: '0805', x: 560, y: 300 },
    { id: 'g1', type: 'generic', name: 'GND', x: 560, y: 420 },
  ],
  nets: [
    net('s1', 'D13', [['u1', 'D13'], ['r1', 'Pin1']]),
    net('s2', 'D12', [['u1', 'D12'], ['r2', 'Pin1']]),
    net('s3', 'D11', [['u1', 'D11'], ['r3', 'Pin1']]),
    net('a1', 'LED1A', [['r1', 'Pin2'], ['d1', 'Anode']]),
    net('a2', 'LED2A', [['r2', 'Pin2'], ['d2', 'Anode']]),
    net('a3', 'LED3A', [['r3', 'Pin2'], ['d3', 'Anode']]),
    net('gnd', 'GND', [['g1', 'GND'], ['d1', 'Cathode'], ['d2', 'Cathode'], ['d3', 'Cathode'], ['u1', 'GND']]),
  ],
  wires: [], texts: [],
});

export const P22_FIXTURES: Record<string, () => Design> = { turned, sourced };

// ── P24: stored copper that follows its pads ─────────────────────────────────
// Kept out of the sets above: their copper is counted elsewhere.

/** byHand with every part's place stored and each end of the drawn copper naming the pad it is on. */
export const byHandPlaced = (): Design => {
  const drawn = (byHand() as unknown as { fab: { tracks: object[]; vias: object[] } }).fab;
  return {
    ...blink(),
    pcb: { u1: { x: 4.06, y: 1.52 }, r1: { x: 17.595, y: 1.52 }, d1: { x: 28.745, y: 1.52 } },
    fab: {
      tracks: [{ ...drawn.tracks[0], ends: [{ part: 'r1', pad: '1' }, null] }, { ...drawn.tracks[1], ends: [null, { part: 'u1', pad: '3' }] }],
      vias: drawn.vias,
    },
  } as Design;
};

/** A four-pin header whose pins 1 and 3 are one net, joined by hand round pin 2 on the top layer. */
export const looped = (): Design => ({
  components: [
    { id: 'j1', type: 'generic', name: 'Connector', x: 100, y: 100 },
    { id: 'r1', type: 'resistor', name: 'Resistor', value: '1k', footprint: '0603', x: 100, y: 300 },
  ],
  nets: [
    net('a', 'A', [['j1', 'P1'], ['j1', 'P3']]),
    net('b', 'B', [['j1', 'P2'], ['r1', 'Pin1']]),
    net('c', 'C', [['j1', 'P4'], ['r1', 'Pin2']]),
  ],
  wires: [], texts: [],
  pcb: { j1: { x: 10, y: 10 }, r1: { x: 10, y: 16 } },
  fab: {
    tracks: [{
      id: 't1', net: 'a', layer: 0, width: 0.25, route: 'r1',
      pts: [{ x: 6.19, y: 10 }, { x: 6.19, y: 8 }, { x: 11.27, y: 8 }, { x: 11.27, y: 10 }],
      ends: [{ part: 'j1', pad: '1' }, { part: 'j1', pad: '3' }],
    }],
  },
} as Design);

/** caged with R1 still outside the cage, and SIG drawn by hand straight from R1 to R2. */
export const fenced = (): Design => {
  const d = caged() as Design & { pcb: Record<string, object> };
  return {
    ...d,
    pcb: { ...d.pcb, r1: { x: 50, y: 34 } },
    fab: {
      tracks: [{
        id: 't1', net: 'sig', layer: 0, width: 0.25, route: 'r1',
        pts: [{ x: 49.175, y: 34 }, { x: 49.175, y: 30 }],
        ends: [{ part: 'r1', pad: '1' }, { part: 'r2', pad: '1' }],
      }],
    },
  } as Design;
};

/** A board whose parts were placed again after its copper was stored: the copper is as it was drawn. */
export const replaced = (make: () => Design, pcb: Record<string, { x: number; y: number; rot?: number; side?: 'bottom' }>) => (): Design => {
  const d = make() as Design & { pcb?: Record<string, object> };
  return { ...d, pcb: { ...d.pcb, ...pcb } } as Design;
};

export const P24_FIXTURES: Record<string, () => Design> = {
  // R1 moved and turned after D13 was drawn to it: the connection is laid again.
  followed: replaced(byHandPlaced, { r1: { x: 20.5, y: 6.5, rot: 90 } }),
  // The header moved and turned: the loop between two of its own pins goes with it.
  carried: replaced(looped, { j1: { x: 15, y: 9, rot: 90 } }),
  // R1 dragged into the cage, where no track can follow it: the drawn track is stretched across the fence.
  stretched: replaced(fenced, { r1: { x: 30, y: 30 } }),
};

// ── P23: fine-pitch packages and breakout boards ──────────────────────────────
// IC pins are numbered, as the Studio requires; the numbers are those of the
// part each board is modelled on, from its KiCad symbol.

/** An ATmega328P-AU (TQFP-32, 0.8 mm pitch) driving four LEDs through a 74HC595 in TSSOP-16. */
export const megaQfp = (): Design => ({
  components: [
    { id: 'v1', type: 'supply', name: 'DC source', value: '5V', x: 60, y: 60 },
    { id: 'g1', type: 'generic', name: 'GND', x: 60, y: 420 },
    { id: 'u1', type: 'ic', name: 'ATmega328P-AU', footprint: 'TQFP-32_7x7mm_P0.8mm', x: 240, y: 220 },
    { id: 'u2', type: 'ic', name: '74HC595', footprint: 'TSSOP-16_4.4x5mm_P0.65mm', x: 420, y: 220 },
    { id: 'c1', type: 'capacitor', name: 'Capacitor', value: '100nF', footprint: '0603', x: 240, y: 80 },
    { id: 'c2', type: 'capacitor', name: 'Capacitor', value: '100nF', footprint: '0603', x: 420, y: 80 },
    ...[1, 2, 3, 4].flatMap((n) => [
      { id: `r${n}`, type: 'resistor', name: 'Resistor', value: '330', footprint: '0603', x: 560, y: 60 + 80 * n },
      { id: `d${n}`, type: 'led', name: 'LED', value: 'red', footprint: '0805', x: 680, y: 60 + 80 * n },
    ]),
  ],
  nets: [
    net('vcc', 'VCC', [['v1', 'VCC'], ['u1', '4'], ['u1', '6'], ['u1', '18'], ['u2', '16'], ['u2', '10'], ['c1', 'Pin1'], ['c2', 'Pin1']]),
    net('gnd', 'GND', [['g1', 'GND'], ['u1', '3'], ['u1', '5'], ['u1', '21'], ['u2', '8'], ['u2', '13'], ['c1', 'Pin2'], ['c2', 'Pin2'], ...[1, 2, 3, 4].map((n): Conn => [`d${n}`, 'Cathode'])]),
    net('ser', 'SER', [['u1', '15'], ['u2', '14']]),
    net('clk', 'SRCLK', [['u1', '17'], ['u2', '11']]),
    net('lat', 'RCLK', [['u1', '14'], ['u2', '12']]),
    ...[['15', 1], ['1', 2], ['2', 3], ['3', 4]].flatMap(([pin, n]) => [
      net(`q${n}`, `Q${n}`, [['u2', String(pin)], [`r${n}`, 'Pin1']]),
      net(`a${n}`, `LED${n}A`, [[`r${n}`, 'Pin2'], [`d${n}`, 'Anode']]),
    ]),
  ],
  wires: [], texts: [],
});

/**
 * An ATmega328P-MU (QFN-32, 0.5 mm pitch) with its exposed pad on ground
 * beside ground pins 3, 5 and 21, and an eight-lead MSOP on its SPI pins.
 */
export const megaQfn = (): Design => ({
  components: [
    { id: 'v1', type: 'supply', name: 'DC source', value: '3.3V', x: 60, y: 60 },
    { id: 'g1', type: 'generic', name: 'GND', x: 60, y: 420 },
    { id: 'u1', type: 'ic', name: 'ATmega328P-MU', footprint: 'QFN-32-1EP_5x5mm_P0.5mm_EP3.1x3.1mm', x: 240, y: 220 },
    { id: 'u2', type: 'ic', name: 'SPI flash', footprint: 'MSOP-8', x: 420, y: 220 },
    { id: 'c1', type: 'capacitor', name: 'Capacitor', value: '100nF', footprint: '0603', x: 240, y: 80 },
    { id: 'c2', type: 'capacitor', name: 'Capacitor', value: '100nF', footprint: '0603', x: 420, y: 80 },
    { id: 'r1', type: 'resistor', name: 'Resistor', value: '330', footprint: '0603', x: 560, y: 140 },
    { id: 'd1', type: 'led', name: 'LED', value: 'green', footprint: '0805', x: 680, y: 140 },
  ],
  nets: [
    net('vcc', 'VCC', [['v1', 'VCC'], ['u1', '4'], ['u1', '6'], ['u1', '18'], ['u2', '8'], ['c1', 'Pin1'], ['c2', 'Pin1']]),
    net('gnd', 'GND', [['g1', 'GND'], ['u1', '3'], ['u1', '5'], ['u1', '21'], ['u1', 'EP'], ['u2', '4'], ['c1', 'Pin2'], ['c2', 'Pin2'], ['d1', 'Cathode']]),
    net('cs', 'CS', [['u1', '14'], ['u2', '1']]),
    net('miso', 'MISO', [['u1', '16'], ['u2', '2']]),
    net('mosi', 'MOSI', [['u1', '15'], ['u2', '5']]),
    net('sck', 'SCK', [['u1', '17'], ['u2', '6']]),
    net('led', 'LED', [['u1', '9'], ['r1', 'Pin1']]),
    net('leda', 'LEDA', [['r1', 'Pin2'], ['d1', 'Anode']]),
  ],
  wires: [], texts: [],
});

/** An STM32F103C8 (LQFP-48, 0.5 mm pitch) with an FT232RL (SSOP-28) on its serial port. */
export const stm32Lqfp = (): Design => ({
  components: [
    { id: 'v1', type: 'supply', name: 'DC source', value: '3.3V', x: 60, y: 60 },
    { id: 'g1', type: 'generic', name: 'GND', x: 60, y: 420 },
    { id: 'u1', type: 'ic', name: 'STM32F103C8T6', footprint: 'LQFP48', x: 260, y: 220 },
    { id: 'u2', type: 'ic', name: 'FT232RL', footprint: 'SSOP-28_5.3x10.2mm_P0.65mm', x: 460, y: 220 },
    ...[1, 2, 3, 4].map((n) => ({ id: `c${n}`, type: 'capacitor', name: 'Capacitor', value: '100nF', footprint: '0402', x: 160 + 80 * n, y: 80 })),
    { id: 'r1', type: 'resistor', name: 'Resistor', value: '1k', footprint: '0402', x: 620, y: 140 },
    { id: 'd1', type: 'led', name: 'LED', value: 'blue', footprint: '0603', x: 700, y: 140 },
  ],
  nets: [
    net('vdd', '3V3', [['v1', 'VCC'], ['u1', '1'], ['u1', '9'], ['u1', '24'], ['u1', '36'], ['u1', '48'], ['u2', '4'], ['u2', '20'], ...[1, 2, 3, 4].map((n): Conn => [`c${n}`, 'Pin1']), ['r1', 'Pin1']]),
    net('gnd', 'GND', [['g1', 'GND'], ['u1', '8'], ['u1', '23'], ['u1', '35'], ['u1', '47'], ['u2', '7'], ['u2', '18'], ['u2', '21'], ...[1, 2, 3, 4].map((n): Conn => [`c${n}`, 'Pin2'])]),
    net('tx', 'TX', [['u1', '30'], ['u2', '5']]),
    net('rx', 'RX', [['u1', '31'], ['u2', '1']]),
    net('rts', 'RTS', [['u1', '32'], ['u2', '3']]),
    net('cts', 'CTS', [['u1', '33'], ['u2', '11']]),
    net('leda', 'LEDA', [['r1', 'Pin2'], ['d1', 'Anode']]),
    net('ledk', 'PC13', [['u1', '2'], ['d1', 'Cathode']]),
  ],
  wires: [], texts: [],
});

/** The 30-pin DOIT ESP32 board with three breakouts on its I2C pins, each named by its Footprint. */
export const breakouts = (): Design => ({
  components: [
    { id: 'e1', type: 'module', name: 'ESP32 Dev Board', footprint: 'ESP32-DEVKIT-V1-30', partNumber: 'ESP32-DEVKIT-V1', x: 120, y: 200 },
    { id: 'p1', type: 'generic', name: 'BMP280', footprint: 'Adafruit_BMP280', x: 420, y: 80 },
    { id: 'o1', type: 'generic', name: 'OLED', footprint: 'ER_OLEDM0.91_1x-I2C', x: 420, y: 220 },
    { id: 'o2', type: 'generic', name: 'OLED', footprint: 'Adafruit_SSD1306', x: 420, y: 360 },
    { id: 'r1', type: 'resistor', name: 'Resistor', value: '4.7k', footprint: '0603', x: 280, y: 100 },
    { id: 'r2', type: 'resistor', name: 'Resistor', value: '4.7k', footprint: '0603', x: 280, y: 180 },
    { id: 'g1', type: 'generic', name: 'GND', x: 280, y: 420 },
  ],
  nets: [
    net('v', '3V3', [['e1', '3V3'], ['p1', 'VIN'], ['o1', 'VCC'], ['o2', 'Vin'], ['r1', 'Pin1'], ['r2', 'Pin1']]),
    net('gnd', 'GND', [['g1', 'GND'], ['e1', 'GND'], ['p1', 'GND'], ['o1', 'GND'], ['o2', 'GND']]),
    net('sda', 'SDA', [['e1', 'D21'], ['p1', 'SDI'], ['o1', 'SDA'], ['o2', 'Data'], ['r1', 'Pin2']]),
    net('scl', 'SCL', [['e1', 'D22'], ['p1', 'SCK'], ['o1', 'SCL'], ['o2', 'Clk'], ['r2', 'Pin2']]),
    net('rst', 'RST', [['e1', 'D4'], ['o2', 'Rst']]),
  ],
  wires: [], texts: [],
});

/**
 * An RP2040 (QFN-56, 0.4 mm pitch). At the default 0.25 mm track no pad of it
 * can be left: every connection to it stays unrouted and the Gerbers are refused.
 */
export const rp2040 = (): Design => ({
  components: [
    { id: 'v1', type: 'supply', name: 'DC source', value: '3.3V', x: 60, y: 60 },
    { id: 'g1', type: 'generic', name: 'GND', x: 60, y: 420 },
    { id: 'u1', type: 'ic', name: 'RP2040', footprint: 'QFN-56-1EP_7x7mm_P0.4mm_EP3.2x3.2mm', x: 260, y: 220 },
    { id: 'c1', type: 'capacitor', name: 'Capacitor', value: '100nF', footprint: '0402', x: 240, y: 80 },
    { id: 'c2', type: 'capacitor', name: 'Capacitor', value: '100nF', footprint: '0402', x: 320, y: 80 },
    { id: 'r1', type: 'resistor', name: 'Resistor', value: '1k', footprint: '0402', x: 480, y: 140 },
    { id: 'd1', type: 'led', name: 'LED', value: 'green', footprint: '0603', x: 560, y: 140 },
  ],
  nets: [
    net('vdd', '3V3', [['v1', 'VCC'], ['u1', '1'], ['u1', '10'], ['u1', '22'], ['u1', '33'], ['u1', '42'], ['u1', '49'], ['c1', 'Pin1'], ['c2', 'Pin1']]),
    net('gnd', 'GND', [['g1', 'GND'], ['u1', '57'], ['c1', 'Pin2'], ['c2', 'Pin2'], ['d1', 'Cathode']]),
    net('led', 'GPIO25', [['u1', '37'], ['r1', 'Pin1']]),
    net('leda', 'LEDA', [['r1', 'Pin2'], ['d1', 'Anode']]),
  ],
  wires: [], texts: [],
});

/** The same board on a fabricator's 0.127 mm minimum with every track 0.15 mm wide: thin enough to leave a 0.4 mm pitch pad. */
export const rp2040Thin = (): Design => ({
  ...rp2040(),
  meta: { rules: { minTraceMm: 0.127, minClearanceMm: 0.127, minDrillMm: 0.3, rules: [{ id: '1', sel: 'net != "none"', prop: 'width', mm: 0.15 }] } },
} as Design);

export const P23_FIXTURES: Record<string, () => Design> = { megaQfp, megaQfn, stm32Lqfp, breakouts, rp2040, rp2040Thin };

// ── P25: parts on the bottom side ────────────────────────────────────────────
// Kept out of the sets above: their numbers are pinned elsewhere, and every
// board there has all its parts on the top.

/**
 * soicTimer with surface-mount parts below: the SOIC-8 (pin 1 marks its
 * handedness), a capacitor and the LED (polarised) on the bottom, each at
 * another turn. C2 sits on the bottom exactly under R2 on the top: two
 * surface-mount parts on opposite sides share board.
 */
export const smdBelow = (): Design => ({
  ...soicTimer(),
  pcb: {
    v1: { x: 2.79, y: 3.7 }, u1: { x: 17.28, y: 3.7, rot: 90, side: 'bottom' }, r1: { x: 30.455, y: 3.7 }, r2: { x: 41.405, y: 3.7, rot: 270 },
    c1: { x: 1.7, y: 14.4 }, c2: { x: 23.825, y: 14.4, side: 'bottom' }, r3: { x: 23.825, y: 14.4 }, d1: { x: 34.975, y: 14.4, rot: 180, side: 'bottom' },
  },
} as Design);

/**
 * dipTimer with through-hole parts below: the DIP-8, an axial resistor and
 * the TO-220 (turned) on the bottom, with the SOT-23, whose three pads tell
 * left from right, beside them on the bottom at a quarter turn.
 */
export const thtBelow = (): Design => ({
  ...dipTimer(),
  pcb: {
    v1: { x: 2.79, y: 5.33 }, u1: { x: 18.44, y: 5.33, side: 'bottom' }, r1: { x: 37.43, y: 5.33, side: 'bottom' }, r2: { x: 57.69, y: 5.33 },
    c1: { x: 2.75, y: 20.41 }, q1: { x: 15.425, y: 20.41, rot: 90, side: 'bottom' }, q2: { x: 30.6, y: 20.41, rot: 270, side: 'bottom' }, q3: { x: 47.39, y: 20.41 },
    r3: { x: 1.475, y: 30.885 },
  },
} as Design);

/**
 * mixed on both sides with the ground pour on: six parts below, chip parts
 * and through-hole ones, turned three ways. C1 is on the bottom under the
 * body of the axial resistor R2 on the top, between its leads. C1 and C2 put
 * surface-mount ground pads in the pour.
 */
export const twoSidedPour = (): Design => ({
  ...mixed(),
  pcb: {
    v1: { x: 2.79, y: 1.52 }, u1: { x: 22.72, y: 1.52 }, r1: { x: 40.89, y: 1.52, side: 'bottom' }, r2: { x: 51.395, y: 1.52 },
    c1: { x: 30.23, y: 12.79, side: 'bottom' }, c2: { x: 2.3, y: 12.79, rot: 90, side: 'bottom' }, l1: { x: 14.35, y: 12.79, rot: 180, side: 'bottom' },
    r3: { x: 30.23, y: 12.79 }, d1: { x: 47.11, y: 12.79, side: 'bottom' }, d2: { x: 64.29, y: 12.79 },
    c3: { x: 2.75, y: 26.04 }, s1: { x: 18, y: 26.04, rot: 90, side: 'bottom' }, p1: { x: 35.5, y: 26.04 }, t1: { x: 53.83, y: 26.04 },
  },
  fab: { pour: true },
} as Design);

/**
 * blink with R1 on the bottom and both of its nets drawn by hand: D13 on the
 * bottom layer all the way to the header, LEDA off R1 on the bottom, through
 * a via, and on the top layer to the LED.
 */
export const byHandBelow = (): Design => ({
  ...blink(),
  pcb: { u1: { x: 4.06, y: 1.52 }, r1: { x: 17.595, y: 1.52, side: 'bottom' }, d1: { x: 28.745, y: 1.52 } },
  fab: {
    tracks: [
      { id: 't1', net: 'sig', layer: 1, width: 0.25, route: 'r1', pts: [{ x: 18.42, y: 1.52 }, { x: 18.5, y: 3 }, { x: 8, y: 3 }, { x: 6.6, y: 1.52 }], ends: [{ part: 'r1', pad: '1', side: 'bottom' }, { part: 'u1', pad: '3' }] },
      { id: 't2', net: 'led', layer: 1, width: 0.25, route: 'r2', pts: [{ x: 16.77, y: 1.52 }, { x: 16.75, y: -0.5 }, { x: 22, y: -0.5 }], ends: [{ part: 'r1', pad: '2', side: 'bottom' }, null] },
      { id: 't3', net: 'led', layer: 0, width: 0.25, route: 'r2', pts: [{ x: 22, y: -0.5 }, { x: 29.75, y: -0.5 }, { x: 29.6825, y: 1.52 }], ends: [null, { part: 'd1', pad: '2' }] },
    ],
    vias: [{ id: 'v1', net: 'led', x: 22, y: -0.5, d: 0.8, drill: 0.4, route: 'r2' }],
  },
} as Design);

/**
 * megaQfn with the QFN-32 on the bottom, turned a quarter, a decoupling
 * capacitor beside it on the bottom, and the ground pour on: fine-pitch pads
 * with rounded corners and a 3.1 mm exposed ground pad on the pour's layer.
 */
export const qfnBelow = (): Design => ({
  ...megaQfn(),
  pcb: {
    v1: { x: 2.79, y: 3.125 }, u1: { x: 16.705, y: 3.125, rot: 90, side: 'bottom' }, u2: { x: 31.005, y: 3.125 }, c1: { x: 43.655, y: 3.125, side: 'bottom' },
    c2: { x: 1.475, y: 14.2 }, r1: { x: 12.425, y: 14.2 }, d1: { x: 23.575, y: 14.2 },
  },
  fab: { pour: true },
} as Design);

export const P25_FIXTURES: Record<string, () => Design> = {
  smdBelow, thtBelow, twoSidedPour, byHandBelow, qfnBelow,
  // R1 turned over after D13 was drawn to its pad on the top layer: the connection is laid again from the bottom layer.
  flippedAfter: replaced(byHandPlaced, { r1: { x: 17.595, y: 1.52, side: 'bottom' } }),
  // The header turned over: the loop between two of its own pins goes with it, mirrored, on the bottom layer.
  carriedOver: replaced(looped, { j1: { x: 10, y: 10, side: 'bottom' } }),
};

// ── P26: outlines and mounting holes the user set ────────────────────────────
// Kept out of the sets above: every board there has the automatic rectangle.
// Each of these has parts on both sides and the ground pour on.

const fabWith = (make: () => Design, fab: Record<string, unknown>) => (): Design => {
  const d = make() as Design & { fab?: Record<string, unknown> };
  return { ...d, fab: { ...d.fab, ...fab } } as Design;
};

/** FILT drawn by hand on the bottom layer of twoSidedPour, from L1 up and along y = 8.13 to D2: on the L-shaped boards that run passes 0.505 mm under the edge beside the inside corner. */
const FILT_BY_HAND = {
  tracks: [{
    id: 't1', net: 'filt', layer: 1, width: 0.25, route: 'r1',
    pts: [{ x: 15.4125, y: 12.79 }, { x: 15.4125, y: 9.13 }, { x: 16.4125, y: 8.13 }, { x: 60, y: 8.13 }, { x: 60, y: 11.5 }, { x: 59.21, y: 12.79 }],
    ends: [{ part: 'l1', pad: '2', side: 'bottom' }, { part: 'd2', pad: '1' }],
  }],
};
const ELL = [{ x: -3, y: -4 }, { x: 56, y: -4 }, { x: 56, y: 7.5 }, { x: 74, y: 7.5 }, { x: 74, y: 34 }, { x: -3, y: 34 }];

export const P26_FIXTURES: Record<string, () => Design> = {
  // A rectangle of a set size, tighter than the automatic one, with three holes of three sizes where the user put them.
  shapedRect: fabWith(twoSidedPour, { outline: { kind: 'rect', x: -3, y: -4, w: 76.5, h: 38 }, holes: [{ x: 9, y: 19.5, d: 3.2 }, { x: 62, y: 20, d: 2.2 }, { x: 43, y: 31, d: 4.3 }] }),
  // A rectangle with 5 mm corners and no list of holes: four corner holes, pulled in past the arcs.
  shapedRound: fabWith(smdBelow, { pour: true, outline: { kind: 'rect', x: -4, y: -4, w: 50, h: 26, r: 5 } }),
  // A 48 mm circle with two holes.
  shapedCircle: fabWith(smdBelow, { pour: true, outline: { kind: 'circle', cx: 21, cy: 7.7, d: 48 }, holes: [{ x: 21.5, y: 9.5, d: 3.2 }, { x: 21, y: -10, d: 2.2 }] }),
  // An L: the top right corner of the board cut away, no holes at all, and a hand-drawn track beside the inside corner.
  shapedEll: fabWith(twoSidedPour, { outline: { kind: 'polygon', pts: ELL }, holes: [], ...FILT_BY_HAND }),
  // The same L with every corner rounded to 3 mm: the inside corner is an arc that bulges into the board.
  shapedEllRound: fabWith(twoSidedPour, { outline: { kind: 'polygon', pts: ELL, r: 3 }, holes: [{ x: 9, y: 19.5, d: 3.2 }, { x: 62, y: 20, d: 2.2 }], ...FILT_BY_HAND }),
  // A rectangle too narrow for the parts: D2 lies across its right edge, and the Gerbers are refused.
  overEdge: fabWith(twoSidedPour, { outline: { kind: 'rect', x: -3, y: -4, w: 70, h: 38 }, holes: [] }),
};

// ── P27: four copper layers ──────────────────────────────────────────────────
// Kept out of the sets above: every board there has two layers. Layer numbers
// are the model's: 0 top, 1 bottom, 2 the inner layer under the top, 3 the
// inner layer above the bottom.

/**
 * Two sixteen-pin headers 5 mm apart, wired in reverse, on a rectangle set
 * close round them (1.5 mm at the sides and below, and room for the upper
 * designator above): every net crosses every other and there is no board to
 * go round on. `layers` is the layer count; on two, two connections stay open.
 */
export const crossedTight = (layers: 2 | 4 = 4) => (): Design => ({
  ...crossed(16),
  pcb: { a: { x: 20, y: 10 }, b: { x: 20, y: 15 } },
  fab: { outline: { kind: 'rect', x: -1.82, y: 6.75, w: 43.64, h: 10.75 }, holes: [], ...(layers === 4 ? { layers: 4 } : {}) },
} as Design);

/** byHandPlaced on four layers, with D13 drawn from R1 on the top, through a via, and on the inner layer under the top to the header's pin. */
export const byHandInner = (): Design => {
  const d = byHandPlaced() as Design & { fab: { tracks: Array<Record<string, unknown>>; vias: object[] } };
  return {
    ...d,
    fab: {
      layers: 4,
      tracks: [d.fab.tracks[0], { ...d.fab.tracks[1], layer: 2, pts: [{ x: 16.75, y: 4 }, { x: 9.08, y: 4 }, { x: 6.6, y: 1.52 }] }],
      vias: d.fab.vias,
    },
  } as Design;
};

const supply = (make: () => Design, name: string): string => (make().nets || []).find((n) => n.name === name)!.id;

export const P27_FIXTURES: Record<string, () => Design> = {
  // Finished only with the inner layers, on a set outline.
  fourCrossed: crossedTight(4),
  // An inner ground plane under the top and a VCC plane above the bottom, through-hole and surface-mount parts.
  fourPlanes: fabWith(mixed, { layers: 4, pour: true, plane: { net: supply(mixed, 'VCC') } }),
  // Parts on both sides and a QFN-32 below, the ground pour on the inner layer under the top and on the bottom as well.
  fourFine: fabWith(qfnBelow, { layers: 4, pour: { layers: [2, 1] } }),
  // Copper drawn by hand on an inner layer.
  fourByHand: byHandInner,
  // The rounded L with parts on both sides and a hand-drawn track, on four layers with both planes.
  fourEll: fabWith(P26_FIXTURES.shapedEllRound, { layers: 4, plane: { net: supply(mixed, 'VCC') } }),
  // fourByHand set back to two layers: the inner track is in no file, and the board is refused until it is dealt with.
  fourBack: () => { const d = byHandInner() as Design & { fab: Record<string, unknown> }; const { layers: _, ...fab } = d.fab; return { ...d, fab } as Design; },
};
