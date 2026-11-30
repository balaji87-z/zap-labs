// P28 A-06: model parameters of a bipolar transistor, a MOSFET and an op-amp.
// Run: node --test studio/app/tests/devices.test.mts
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  bjtParams, GENERIC_BJT_NOTE, mosParams, kpFor, GENERIC_MOS_NOTE, opampParams, GENERIC_OPAMP_NOTE,
} from '../src/canvas/devices.ts';
import type { MosParams } from '../src/canvas/devices.ts';
import { symbolFor } from '../../site/js/viewer/schematic.mjs';

// The seven transistors the roadmap names (A-06), with the polarity of each.
const NPN = ['2N2222', '2N3904', 'BC547', 'BC337'];
const PNP = ['2N3906', 'BC557', 'BC327'];
const PARTS: Array<[string, 1 | -1]> = [
  ...NPN.map((part): [string, 1 | -1] => [part, 1]),
  ...PNP.map((part): [string, 1 | -1] => [part, -1]),
];

// The figures the roadmap sets for a transistor it does not know.
const GENERIC = { is: 1e-14, bf: 100, icMax: 0.2 };
const figures = (p: { is: number; bf: number; icMax: number }) => ({ is: p.is, bf: p.bf, icMax: p.icMax });

test('every NPN part is polarity 1 and every PNP part is polarity −1', () => {
  for (const part of NPN) assert.equal(bjtParams(part, '').p.polarity, 1, part);
  for (const part of PNP) assert.equal(bjtParams(part, '').p.polarity, -1, part);
});

test('a part is found in any case, with a suffix, and by its name when the value is empty', () => {
  for (const [part, polarity] of PARTS) {
    for (const value of [part.toLowerCase(), `${part}A`, `${part}-25`, ` ${part} TO-92 `]) {
      assert.equal(bjtParams(value, 'Q1').p.polarity, polarity, value);
    }
    for (const value of ['', undefined, null]) {
      assert.equal(bjtParams(value, `${part} driver`).p.polarity, polarity, `${part} by name`);
    }
  }
});

test('a part number in the value beats one in the name', () => {
  assert.equal(bjtParams('2N3904', 'was a 2N3906').p.polarity, 1);
  assert.equal(bjtParams('BC557', 'BC547 pair').p.polarity, -1);
  assert.equal(bjtParams('BC327', 'NPN switch').p.polarity, -1, 'a part number beats a word');
});

test('a part is modelled with the polarity the schematic draws it with', () => {
  for (const [part, polarity] of PARTS) {
    const symbol = polarity === 1 ? 'npn' : 'pnp';
    assert.equal(symbolFor({ type: 'transistor', name: 'Q1', value: part }), symbol, `${part} as a value`);
    assert.equal(symbolFor({ type: 'generic', name: part }), symbol, `${part} as a name`);
  }
});

// The gain and the collector limit of each row, as its datasheet states them
// (the sheets are named beside the rows in devices.ts): the lowest hFE it
// guarantees for the part number, and its absolute maximum continuous
// collector current in amps.
const ROWS: Record<string, { bf: number; icMax: number }> = {
  '2N2222': { bf: 75, icMax: 0.6 },
  '2N3904': { bf: 100, icMax: 0.2 },
  BC547: { bf: 110, icMax: 0.1 },
  BC337: { bf: 100, icMax: 0.8 },
  '2N3906': { bf: 100, icMax: 0.2 },
  BC557: { bf: 120, icMax: 0.1 },
  BC327: { bf: 100, icMax: 0.8 },
};

test('every named part returns its row with no note', () => {
  assert.deepEqual(Object.keys(ROWS).sort(), PARTS.map(([part]) => part).sort());
  for (const [part, polarity] of PARTS) {
    for (const [value, name] of [[part, 'Q1'], [part.toLowerCase(), ''], ['', `${part} switch`], [`${part}A`, 'Q1']] as const) {
      const found = bjtParams(value, name);
      assert.deepEqual(found.p, { polarity, is: 1e-14, bf: ROWS[part].bf, br: 1, icMax: ROWS[part].icMax }, `${value} / ${name}`);
      assert.equal(found.note, undefined, `${value} / ${name}`);
      assert.ok(!('note' in found), `${value} / ${name}: no note at all`);
    }
  }
});

test('a row holds magnitudes: the gain and the collector limit of a PNP part are positive', () => {
  for (const [part] of PARTS) {
    const { p } = bjtParams(part, '');
    assert.ok(p.bf > 0 && p.icMax > 0 && p.is > 0 && p.br > 0, part);
  }
});

test('an unknown value is the generic transistor, with the roadmap\'s note', () => {
  assert.equal(GENERIC_BJT_NOTE, 'modelled as a generic small-signal transistor (β 100)');
  for (const value of ['', undefined, null, 'NPN', 'TIP31', '2N5551', '10k', 'transistor']) {
    const { p, note } = bjtParams(value, 'Q1');
    assert.deepEqual(figures(p), GENERIC, String(value));
    assert.equal(p.polarity, 1, `${value}: an NPN unless it says otherwise`);
    assert.ok(p.br > 0 && Number.isFinite(p.br), String(value));
    assert.equal(note, GENERIC_BJT_NOTE, String(value));
  }
});

test('an unknown transistor is a PNP when its value or its name says so', () => {
  for (const [value, name] of [['PNP', 'Q1'], ['', 'PNP transistor'], ['2N5401 pnp', 'Q1'], [undefined, 'High-side pnp']] as const) {
    const { p, note } = bjtParams(value, name);
    assert.equal(p.polarity, -1, `${value} / ${name}`);
    assert.deepEqual(figures(p), GENERIC);
    assert.equal(note, GENERIC_BJT_NOTE);
  }
});

test('each call returns parameters of its own', () => {
  for (const value of ['BC547', 'unknown']) {
    const before = bjtParams(value, '').p.bf;
    bjtParams(value, '').p.bf = 1;
    assert.equal(bjtParams(value, '').p.bf, before, value);
  }
});

// ── MOSFETs ─────────────────────────────────────────────────────────────────

// The eight MOSFETs the roadmap names (A-06), with what each datasheet states
// (the sheets are named beside the rows in devices.ts), all as magnitudes: the
// gate threshold in volts, one on-resistance row (ohms, at a gate voltage in
// volts and a drain current in amps), the absolute maximum continuous drain
// current in amps, and Kp in A/V² worked out by hand from the row.
const MOS: Record<string, { polarity: 1 | -1; vth: number; rds: number; vgs: number; id: number; idMax: number; kp: number }> = {
  // Vds = 0.075 × 1.8 = 0.135 V; Kp = 0.075 / (2.4 × 0.135 − 0.135²/2)
  '2N7000': { polarity: 1, vth: 2.1, rds: 1.8, vgs: 4.5, id: 0.075, idMax: 0.2, kp: 0.2382 },
  // Vds = 0.05 × 1.7 = 0.085 V; Kp = 0.05 / (2.9 × 0.085 − 0.085²/2)
  '2N7002': { polarity: 1, vth: 2.1, rds: 1.7, vgs: 5, id: 0.05, idMax: 0.115, kp: 0.2059 },
  // Vds = 0.2 × 1.8 = 0.36 V; Kp = 0.2 / (8 × 0.36 − 0.36²/2)
  BS170: { polarity: 1, vth: 2.0, rds: 1.8, vgs: 10, id: 0.2, idMax: 0.5, kp: 0.07104 },
  // Vds = 25 × 0.025 = 0.625 V; Kp = 25 / (3.5 × 0.625 − 0.625²/2)
  IRLZ44N: { polarity: 1, vth: 1.5, rds: 0.025, vgs: 5, id: 25, idMax: 47, kp: 12.55 },
  // Vds = 17 × 0.077 = 1.309 V; Kp = 17 / (7 × 1.309 − 1.309²/2)
  IRF540: { polarity: 1, vth: 3.0, rds: 0.077, vgs: 10, id: 17, idMax: 28, kp: 2.047 },
  // Vds = 0.2 × 14 = 2.8 V; Kp = 0.2 / (7.75 × 2.8 − 2.8²/2)
  BS250: { polarity: -1, vth: 2.25, rds: 14, vgs: 10, id: 0.2, idMax: 0.23, kp: 0.01125 },
  // Vds = 11 × 0.2 = 2.2 V; Kp = 11 / (7 × 2.2 − 2.2²/2)
  IRF9540: { polarity: -1, vth: 3.0, rds: 0.2, vgs: 10, id: 11, idMax: 19, kp: 0.8475 },
  // Vds = 3.7 × 0.047 = 0.1739 V; Kp = 3.7 / (3.6 × 0.1739 − 0.1739²/2)
  AO3401: { polarity: -1, vth: 0.9, rds: 0.047, vgs: 4.5, id: 3.7, idMax: 4, kp: 6.056 },
};
const N_CHANNEL = ['2N7000', '2N7002', 'BS170', 'IRLZ44N', 'IRF540'];
const P_CHANNEL = ['BS250', 'IRF9540', 'AO3401'];

// The level-1 drain current of roadmap A-09, for a device that is on, as
// magnitudes: triode below Vov, saturation at and above it.
function drainCurrent(p: MosParams, vgs: number, vds: number): number {
  const vov = vgs - p.vth;
  if (vov <= 0) return 0;
  const shape = vds < vov ? vov * vds - (vds * vds) / 2 : (vov * vov) / 2;
  return p.kp * shape * (1 + p.lambda * vds);
}

test('every N-channel part is polarity 1 and every P-channel part is polarity −1', () => {
  assert.deepEqual(Object.keys(MOS).sort(), [...N_CHANNEL, ...P_CHANNEL].sort());
  for (const part of N_CHANNEL) assert.equal(mosParams(part, '').p.polarity, 1, part);
  for (const part of P_CHANNEL) assert.equal(mosParams(part, '').p.polarity, -1, part);
});

test('every named MOSFET returns its row with no note', () => {
  for (const [part, row] of Object.entries(MOS)) {
    for (const [value, name] of [[part, 'M1'], [part.toLowerCase(), ''], ['', `${part} switch`], [undefined, part], [` ${part} TO-92 `, 'M1']] as const) {
      const found = mosParams(value, name);
      assert.equal(found.p.polarity, row.polarity, `${value} / ${name}`);
      assert.equal(found.p.vth, row.vth, `${value} / ${name}`);
      assert.equal(found.p.idMax, row.idMax, `${value} / ${name}`);
      assert.equal(found.p.lambda, 0, `${value} / ${name}`);
      assert.ok(Math.abs(found.p.kp / row.kp - 1) < 5e-4, `${value} / ${name}: Kp ${found.p.kp}, by hand ${row.kp}`);
      assert.ok(!('note' in found), `${value} / ${name}: no note`);
    }
  }
});

test('the model of a named MOSFET has the on-resistance its datasheet states', () => {
  for (const [part, row] of Object.entries(MOS)) {
    const { p } = mosParams(part, '');
    const vds = row.id * row.rds;
    assert.ok(vds < row.vgs - p.vth, `${part}: the datasheet's point is in the triode region`);
    assert.ok(Math.abs(drainCurrent(p, row.vgs, vds) / row.id - 1) < 1e-12, `${part}: ${row.id} A at ${row.vgs} V on the gate and ${vds} V across it`);
    assert.equal(p.kp, kpFor(row.vth, row.vgs, row.id, row.rds), part);
  }
});

test('a row holds magnitudes: the figures of a P-channel part are positive', () => {
  for (const part of Object.keys(MOS)) {
    const { p } = mosParams(part, '');
    assert.ok(p.vth > 0 && p.kp > 0 && p.idMax > 0 && p.lambda >= 0, part);
  }
});

test('a MOSFET is modelled with the channel the schematic draws it with', () => {
  for (const [part, row] of Object.entries(MOS)) {
    const symbol = row.polarity === 1 ? 'nmos' : 'pmos';
    assert.equal(symbolFor({ type: 'mosfet', name: 'M1', value: part }), symbol, `${part} as a value`);
    assert.equal(symbolFor({ type: 'generic', name: part }), symbol, `${part} as a name`);
  }
});

test('a part number in the value beats one in the name, and a 2N7002 is not a 2N7000', () => {
  assert.equal(mosParams('2N7000', 'was a BS250').p.polarity, 1);
  assert.equal(mosParams('AO3401', 'N-channel switch').p.polarity, -1, 'a part number beats a word');
  assert.equal(mosParams('2N7002', '').p.idMax, 0.115);
  assert.equal(mosParams('2N7000', '').p.idMax, 0.2);
  assert.equal(mosParams('IRF9540', '').p.polarity, -1, 'an IRF9540 is not read as an IRF540');
});

test('an IRF540N and an IRF9540N are other devices: modelled on the plain part, and the note says so', () => {
  for (const part of ['IRF540', 'IRF9540']) {
    for (const value of [`${part}N`, `${part.toLowerCase()}n`, `${part}NPbF`]) {
      const found = mosParams(value, 'M1');
      assert.deepEqual(found.p, mosParams(part, 'M1').p, value);
      assert.equal(found.note, `the ${part}N is a different device from the ${part} — modelled with the ${part}'s figures`, value);
    }
    assert.ok(!('note' in mosParams(`${part}PbF`, 'M1')), `${part}PbF is the plain part`);
  }
});

test('an unknown MOSFET is the generic one, with a note', () => {
  assert.equal(GENERIC_MOS_NOTE, 'modelled as a generic small-signal MOSFET (Vth 2 V)');
  for (const value of ['', undefined, null, 'MOSFET', 'N-channel', 'IRFZ44N', 'FQP30N06L', 'nmos', '10k']) {
    const { p, note } = mosParams(value, 'M1');
    assert.deepEqual(p, { polarity: 1, vth: 2, kp: 0.1, lambda: 0, idMax: 0.2 }, String(value));
    assert.equal(note, GENERIC_MOS_NOTE, String(value));
  }
});

test('an unknown MOSFET is P-channel when its value or its name says so', () => {
  for (const [value, name] of [['PMOS', 'M1'], ['p-mos', 'M1'], ['', 'P-channel MOSFET'], ['FQP27P06 p-ch', 'M1'], [undefined, 'High-side P channel']] as const) {
    const { p, note } = mosParams(value, name);
    assert.deepEqual(p, { polarity: -1, vth: 2, kp: 0.1, lambda: 0, idMax: 0.2 }, `${value} / ${name}`);
    assert.equal(note, GENERIC_MOS_NOTE);
  }
});

test('each call returns MOSFET parameters of its own', () => {
  for (const value of ['2N7000', 'unknown']) {
    const before = mosParams(value, '').p.kp;
    mosParams(value, '').p.kp = 1e9;
    assert.equal(mosParams(value, '').p.kp, before, value);
  }
});

// ── Op-amps ─────────────────────────────────────────────────────────────────

// The six parts the roadmap names (A-06), with what each datasheet states (the
// sheets are named beside the rows in devices.ts): the open-loop gain in V/V,
// the gain-bandwidth product in hertz, how far the output stops from each
// supply in volts, and the short-circuit output current in amps (Infinity
// where the sheet states none).
const OPAMPS: Record<string, { a0: number; gbw: number; headHigh: number; headLow: number; iscMax: number }> = {
  LM358: { a0: 100e3, gbw: 0.7e6, headHigh: 1.5, headLow: 0.005, iscMax: 0.04 },
  LM324: { a0: 100e3, gbw: 1.2e6, headHigh: 1.5, headLow: 0.005, iscMax: 0.04 },
  // ±13.5 V on ±15 V supplies
  TL072: { a0: 200e3, gbw: 5.25e6, headHigh: 15 - 13.5, headLow: 15 - 13.5, iscMax: Infinity },
  TL081: { a0: 200e3, gbw: 5.25e6, headHigh: 15 - 13.5, headLow: 15 - 13.5, iscMax: Infinity },
  // 112 dB is 10^5.6 = 398,107
  MCP6002: { a0: 398107, gbw: 1.0e6, headHigh: 0.025, headLow: 0.025, iscMax: 0.023 },
  LM393: { a0: 200e3, gbw: 1e6, headHigh: 0, headLow: 0.15, iscMax: 0.016 },
};
// The one part of the six the model is not: its note says how.
const LM393_NOTE = 'the LM393 is a comparator with an open-collector output — modelled as driving its output both ways, with a generic gain-bandwidth (1 MHz)';
const IDEAL = { a0: 1e5, gbw: 1e6, headHigh: 0, headLow: 0, iscMax: Infinity };

test('every named op-amp returns its row, with no note unless the model is not that part', () => {
  for (const [part, row] of Object.entries(OPAMPS)) {
    for (const [value, name] of [[part, 'U1'], [part.toLowerCase(), ''], ['', `${part} buffer`], [undefined, part], [`${part}P`, 'U1'], [` ${part} DIP-8 `, 'U1']] as const) {
      const found = opampParams(value, name);
      const { a0, ...rest } = found.p;
      const { a0: wanted, ...others } = row;
      assert.deepEqual(rest, others, `${value} / ${name}`);
      assert.ok(Math.abs(a0 / wanted - 1) < 1e-5, `${value} / ${name}: gain ${a0}`);
      if (part === 'LM393') assert.equal(found.note, LM393_NOTE, `${value} / ${name}`);
      else assert.ok(!('note' in found), `${value} / ${name}: no note`);
    }
  }
});

test('an op-amp row is one the model can use', () => {
  for (const part of Object.keys(OPAMPS)) {
    const { p } = opampParams(part, '');
    assert.ok(p.a0 >= 1e4 && Number.isFinite(p.a0), `${part}: gain`);
    assert.ok(p.gbw > 0 && Number.isFinite(p.gbw), `${part}: gain-bandwidth`);
    assert.ok(p.headHigh >= 0 && p.headLow >= 0, `${part}: headroom`);
    assert.ok(p.headHigh + p.headLow < 5, `${part}: the output moves on a 5 V supply`);
    assert.ok(p.iscMax > 0, `${part}: output current`);
  }
});

test('an op-amp is modelled when the schematic draws it as one, and a longer number is another part', () => {
  for (const part of Object.keys(OPAMPS)) {
    assert.equal(symbolFor({ type: 'generic', name: part }), 'opamp', part);
    assert.equal(symbolFor({ type: 'opamp', name: 'U1', value: part }), 'opamp', part);
    const longer = opampParams(`${part}0`, 'U1');
    assert.deepEqual(longer.p, IDEAL, `${part}0`);
    assert.equal(longer.note, GENERIC_OPAMP_NOTE, `${part}0`);
  }
  assert.deepEqual(opampParams('LM35', 'U1').p, IDEAL, 'an LM35 is not an LM358');
});

test('a part number in the value beats one in the name', () => {
  assert.equal(opampParams('MCP6002', 'was an LM358').p.headHigh, 0.025);
  assert.equal(opampParams('LM358', 'MCP6002 stage').p.headHigh, 1.5);
  assert.equal(opampParams('', 'TL072 filter').p.gbw, 5.25e6);
});

test('a B or H version is another device: modelled on the plain part, and the note says so', () => {
  for (const [part, letter] of [['LM358', 'B'], ['LM324', 'B'], ['LM393', 'B'], ['TL072', 'H'], ['TL081', 'H']]) {
    for (const value of [`${part}${letter}`, `${part}${letter}`.toLowerCase(), `${part}${letter}IDR`]) {
      const found = opampParams(value, 'U1');
      assert.deepEqual(found.p, opampParams(part, 'U1').p, value);
      assert.equal(found.note, `the ${part}${letter} is a different device from the ${part} — modelled with the ${part}'s figures`, value);
    }
  }
  assert.ok(!('note' in opampParams('LM358A', 'U1')), 'an LM358A is in the LM358 table');
  assert.ok(!('note' in opampParams('TL072CP', 'U1')));
});

test('an unknown op-amp is the ideal one, with the roadmap\'s note', () => {
  assert.equal(GENERIC_OPAMP_NOTE, 'ideal op-amp, output limited to its supply pins');
  for (const value of ['', undefined, null, 'op-amp', 'NE5532', 'LM741', 'comparator', '10k']) {
    const { p, note } = opampParams(value, 'U1');
    assert.deepEqual(p, IDEAL, String(value));
    assert.equal(note, GENERIC_OPAMP_NOTE, String(value));
  }
});

test('each call returns op-amp parameters of its own', () => {
  for (const value of ['LM358', 'unknown']) {
    const before = opampParams(value, '').p.a0;
    opampParams(value, '').p.a0 = 1;
    assert.equal(opampParams(value, '').p.a0, before, value);
  }
});
