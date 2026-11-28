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
