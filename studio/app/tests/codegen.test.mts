// P12b tests: the §6 blocks→C++ codegen (the same blocks always make the same
// sketch; unknown blocks refuse honestly) and the solver's pin-source
// coupling (a driven MCU pin clamps its net; the MCU part never blocks).
// Run: node --test studio/app/tests/codegen.test.mts
import test from 'node:test';
import assert from 'node:assert/strict';
import type { Design } from '../src/canvas/model.ts';
import { blocksToCpp, STARTER_PROGRAM } from '../src/canvas/codegen.ts';
import { solveDc, roleOf } from '../src/canvas/solver.ts';

test('starter program: the classic blink, pins D0–D13 syntax in C++', () => {
  const r = blocksToCpp(STARTER_PROGRAM);
  assert.equal(r.ok, true, r.error);
  assert.match(r.cpp, /#include <Arduino\.h>/);
  assert.match(r.cpp, /void setup\(\) \{\n  pinMode\(13, OUTPUT\);\n\}/, 'setup body');
  assert.match(r.cpp, /void loop\(\) \{\n  digitalWrite\(13, HIGH\);\n  delay\(200\);\n  digitalWrite\(13, LOW\);\n  delay\(200\);\n\}/, 'loop body');
  assert.deepEqual(r.drivePins, ['D13']);
});

test('determinism: the same blocks always make the same sketch', () => {
  const a = blocksToCpp(STARTER_PROGRAM);
  const b = blocksToCpp(JSON.parse(JSON.stringify(STARTER_PROGRAM)));
  assert.equal(a.cpp, b.cpp);
});

test('statement order follows the block chain', () => {
  const j = {
    blocks: {
      blocks: [{
        type: 'uno_program',
        inputs: {
          SETUP: { block: { type: 'uno_pin_mode', fields: { PIN: 'D8', MODE: 'OUTPUT' } } },
          LOOP: {
            block: {
              type: 'uno_delay', fields: { MS: 50 },
              next: { block: { type: 'uno_digital_write', fields: { PIN: 'D8', VALUE: 'LOW' } } },
            },
          },
        },
      }],
    },
  };
  const r = blocksToCpp(j);
  assert.equal(r.ok, true);
  const di = r.cpp.indexOf('delay(50);');
  const wi = r.cpp.indexOf('digitalWrite(8, LOW);');
  assert.ok(di > 0 && wi > di, 'the chain order is the code order');
  assert.deepEqual(r.drivePins, ['D8']);
});

test('the stored shape (meta.blocks, no wrapper) still generates', () => {
  // design.meta.blocks is Blockly's serialization save — { languageVersion,
  // blocks: [...] } — one level shallower than the WorkspaceJson wrapper the
  // other tests hand in. autoCompile passes meta.blocks through directly; a
  // shape check that only read .blocks.blocks reported "no Arduino program
  // block" for a program that exists, so the MCU never compiled or ran.
  const saved = {
    languageVersion: 0,
    blocks: [{
      type: 'uno_program',
      inputs: {
        SETUP: { block: { type: 'uno_pin_mode', fields: { PIN: 'D13', MODE: 'OUTPUT' } } },
        LOOP: { block: { type: 'uno_digital_write', fields: { PIN: 'D13', VALUE: 'HIGH' } } },
      },
    }],
  };
  const r = blocksToCpp(saved);
  assert.equal(r.ok, true, r.error);
  assert.match(r.cpp, /pinMode\(13, OUTPUT\)/);
  assert.deepEqual(r.drivePins, ['D13']);
});

test('honest refusals: no program block / loose blocks / unknown blocks / bad fields', () => {
  assert.equal(blocksToCpp(null).ok, false);
  assert.match(blocksToCpp(null).error!, /no Arduino program block/);
  const loose = { blocks: { blocks: [
    { type: 'uno_program', inputs: {} },
    { type: 'uno_delay', fields: { MS: 10 } },
  ] } };
  assert.match(blocksToCpp(loose).error!, /Loose blocks/);
  const unknown = { blocks: { blocks: [{ type: 'uno_program', inputs: { SETUP: { block: { type: 'uno_mystery' } } } }] } };
  assert.match(blocksToCpp(unknown).error!, /has no Arduino statement yet/);
  const badPin = { blocks: { blocks: [{ type: 'uno_program', inputs: { SETUP: { block: { type: 'uno_pin_mode', fields: { PIN: 'D99', MODE: 'OUTPUT' } } } } }] } };
  assert.match(blocksToCpp(badPin).error!, /not understood/);
  const badDelay = { blocks: { blocks: [{ type: 'uno_program', inputs: { LOOP: { block: { type: 'uno_delay', fields: { MS: -5 } } } } }] } };
  assert.match(blocksToCpp(badDelay).error!, /not a number of milliseconds/);
});

test('A-pins emit the A-macros; INPUT_PULLUP is honoured', () => {
  const j = { blocks: { blocks: [{ type: 'uno_program', inputs: { SETUP: { block: { type: 'uno_pin_mode', fields: { PIN: 'A3', MODE: 'INPUT_PULLUP' } } } } }] } };
  const r = blocksToCpp(j);
  assert.equal(r.ok, true);
  assert.match(r.cpp, /pinMode\(A3, INPUT_PULLUP\);/);
  assert.deepEqual(r.drivePins, [], 'input pullup does not drive net sources');
});

/* ── §4.5: the serial monitor + analog/PWM codegen ──────────────────────── */
test('§4.5a serial: begin + print + println emit real Arduino calls', () => {
  const j = { blocks: { blocks: [{ type: 'uno_program', inputs: {
    SETUP: { block: { type: 'uno_serial_begin', fields: { BAUD: '9600' } } },
    LOOP: { block: { type: 'uno_serial_print', fields: { TEXT: 'hello world', LINE: '1' } } },
  } }] } };
  const r = blocksToCpp(j);
  assert.equal(r.ok, true, r.error);
  assert.match(r.cpp, /Serial\.begin\(9600\);/);
  assert.match(r.cpp, /Serial\.println\("hello world"\);/);
  const sameLine = { blocks: { blocks: [{ type: 'uno_program', inputs: { LOOP: { block: { type: 'uno_serial_print', fields: { TEXT: 'hi', LINE: '0' } } } } }] } };
  assert.match(blocksToCpp(sameLine).cpp, /Serial\.print\("hi"\);/);
});

test('§4.5a serial: printed text is emitted as one C string (no injection)', () => {
  // a payload shaped like code must stay one escaped string, not splice into C
  const j = { blocks: { blocks: [{ type: 'uno_program', inputs: { LOOP: {
    block: { type: 'uno_serial_print', fields: { TEXT: 'Serial.print(1); danger', LINE: '1' } },
  } } }] } };
  const r = blocksToCpp(j);
  assert.equal(r.ok, true);
  // count statements (println at line-start, not the payload's own text)
  const stmts = (r.cpp.match(/^\s*Serial\.\w+\(/gm) || []).length;
  assert.equal(stmts, 1, `the payload is one print, not an injected statement (${stmts})`);
  assert.ok(r.cpp.includes('Serial.println("Serial.print(1); danger")'), 'the payload is quoted whole');
});

test('§4.5a serial: an out-of-range baud rate is refused, not clamped', () => {
  const j = { blocks: { blocks: [{ type: 'uno_program', inputs: { SETUP: { block: { type: 'uno_serial_begin', fields: { BAUD: '50' } } } } }] } };
  assert.match(blocksToCpp(j).error!, /not a baud rate/);
});

test('§4.5b analog: the reading block emits analogRead on an A-pin', () => {
  const j = { blocks: { blocks: [{ type: 'uno_program', inputs: {
    SETUP: { block: { type: 'uno_serial_begin', fields: { BAUD: '115200' } } },
    LOOP: { block: { type: 'uno_serial_print_analog', fields: { PIN: 'A0', LINE: '1' } } },
  } }] } };
  const r = blocksToCpp(j);
  assert.equal(r.ok, true, r.error);
  assert.match(r.cpp, /Serial\.println\(analogRead\(A0\)\);/);
});

test('§4.5b analog: a D-pin in an analog slot is refused, not silently coerced', () => {
  const j = { blocks: { blocks: [{ type: 'uno_program', inputs: { LOOP: { block: { type: 'uno_serial_print_analog', fields: { PIN: 'D7', LINE: '1' } } } } }] } };
  assert.match(blocksToCpp(j).error!, /not an analog input/);
});

test('§4.5b PWM: analogWrite emits on a digital pin and joins drivePins', () => {
  const j = { blocks: { blocks: [{ type: 'uno_program', inputs: {
    SETUP: { block: { type: 'uno_pin_mode', fields: { PIN: 'D9', MODE: 'OUTPUT' } } },
    LOOP: { block: { type: 'uno_analog_write', fields: { PIN: 'D9', DUTY: 200 } } },
  } }] } };
  const r = blocksToCpp(j);
  assert.equal(r.ok, true, r.error);
  assert.match(r.cpp, /analogWrite\(9, 200\);/);
  assert.deepEqual(r.drivePins, ['D9']);
});

test('§4.5b PWM: duty is refused outside 0–255 and junk refused', () => {
  const big = { blocks: { blocks: [{ type: 'uno_program', inputs: { LOOP: { block: { type: 'uno_analog_write', fields: { PIN: 'D3', DUTY: 9999 } } } } }] } };
  const r = blocksToCpp(big);
  assert.equal(r.ok, false);
  assert.match(r.error!, /out of range/);
  const junk = { blocks: { blocks: [{ type: 'uno_program', inputs: { LOOP: { block: { type: 'uno_analog_write', fields: { PIN: 'D3', DUTY: 'fast' } } } } }] } };
  assert.match(blocksToCpp(junk).error!, /out of range/);
});

test('§4.5b PWM: the dropdown value carries a "(PWM)" label the generator strips', () => {
  // The PWM picker's value is the human label "D3 (PWM)", not the bare pin.
  // pinToken must keep the pin symbol and drop the suffix, or the sketch
  // generates nothing and the LED never lights (P13 harness failure).
  const j = { blocks: { blocks: [{ type: 'uno_program', inputs: {
    LOOP: { block: {
      type: 'uno_analog_write', fields: { PIN: 'D3 (PWM)', DUTY: 128 },
      next: { block: { type: 'uno_serial_print_analog', fields: { PIN: 'A0', LINE: '1' } } },
    } },
  } }] } };
  const r = blocksToCpp(j);
  assert.equal(r.ok, true, r.error);
  assert.match(r.cpp, /analogWrite\(3, 128\);/);
  assert.match(r.cpp, /analogRead\(A0\)/);
});

// ── the MCU coupling into the solver ────────────────────────────────────────

function unoBoard(): { d: Design; refs: Map<string, string> } {
  const d: Design = {
    components: [
      { id: 'u1', type: 'module', name: 'Arduino Uno', x: 0, y: 0 },
      { id: 'r1', type: 'resistor', name: 'R1', value: '150', x: 0, y: 0 },
      { id: 'led1', type: 'led', name: 'LED', value: 'red', x: 0, y: 0 },
    ],
    nets: [
      { id: 'd13', name: 'D13', connections: [{ componentId: 'u1', pinId: 'D13' }, { componentId: 'r1', pinId: 'Pin1' }] },
      { id: 'a', name: 'A', connections: [{ componentId: 'r1', pinId: 'Pin2' }, { componentId: 'led1', pinId: 'Anode' }] },
      { id: 'gnd', name: 'GND', connections: [{ componentId: 'u1', pinId: 'D0' }, { componentId: 'led1', pinId: 'Cathode' }] },
    ],
  };
  const refs = new Map([['u1', 'U1'], ['r1', 'R1'], ['led1', 'D1']]);
  return { d, refs };
}

test('the MCU part no longer blocks the solve; its un-driven state is dark', () => {
  assert.equal(roleOf({ type: 'module', name: 'Arduino Uno' }), 'mcu');
  const { d, refs } = unoBoard();
  const r = solveDc(d, refs);
  // No ground part and no driven pin — the no-ground check fires honestly...
  assert.equal(r.ok, false);
  assert.equal(r.ok === false ? r.kind : '', 'no-ground');
});

test('driven pins clamp their nets: HIGH lights the LED, LOW unlights it', () => {
  const { d, refs } = unoBoard();
  // pin HIGH on D13, pin LOW on D0 (the LED's return path) — a programmed blink edge
  const hi = solveDc(d, refs, { pinSources: [
    { comp: 'u1', pin: 'D13', volts: 5 },
    { comp: 'u1', pin: 'D0', volts: 0 },
  ] });
  assert.equal(hi.ok, true, hi.ok === false ? hi.reason : '');
  if (!hi.ok) return;
  const d1 = hi.devices.find((x) => x.ref === 'D1')!;
  assert.ok(d1.amps > 0.005 && d1.amps < 0.03, `lit within the led envelope (${d1.amps * 1000} mA)`);
  const lo = solveDc(d, refs, { pinSources: [{ comp: 'u1', pin: 'D13', volts: 0 }] });
  assert.equal(lo.ok, true);
  if (!lo.ok) return;
  const off = lo.devices.find((x) => x.ref === 'D1')!;
  assert.ok(off.amps < 1e-6, `off (${off.amps})`);
});

test('an undriven pin (no source entry) drives nothing — honest, not invented', () => {
  const { d, refs } = unoBoard();
  const r = solveDc(d, refs, { pinSources: [{ comp: 'u1', pin: 'D9', volts: 5 }] });
  // D9 connects to nothing → no source edge at all; with no LOW clamp and no
  // GND part the honest answer is the no-ground block, never an invented 0 V.
  assert.equal(r.ok, false);
  if (r.ok) return;
  assert.equal(r.kind, 'no-ground');
});
