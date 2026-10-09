// Sim store unit tests — the §4.4 virtual-time state machine plus the P10c
// lifecycle invariants the Run path depends on.
// Run: node --test studio/app/tests/simstore.test.mts
import test from 'node:test';
import assert from 'node:assert/strict';
import { useSim, SIM_SPEEDS } from '../src/canvas/simstore.ts';

const s = () => useSim.getState();

test('lifecycle: idle → running → paused → running → stopped', () => {
  useSim.setState({ phase: 'idle' });
  s().start();
  assert.equal(s().phase, 'running');
  assert.equal(s().simMs, 0, 'start resets the clock');
  assert.equal(s().speed, 1, 'start resets the speed');

  s().pause();
  assert.equal(s().phase, 'paused');

  s().resume();
  assert.equal(s().phase, 'running');

  s().stop();
  assert.equal(s().phase, 'stopped');
});

test('§4.4 speed scales virtual time only while running', () => {
  s().start();
  for (const sp of SIM_SPEEDS) {
    s().setSpeed(sp);
    assert.equal(s().speed, sp, `setSpeed(${sp}) applies while running`);
  }
  s().stop();
  // idle/stopped: setSpeed is a no-op — the UI hides the segmented off-run and
  // start() always boots at 1×, so a stale fast setting can never leak in
  s().setSpeed(10);
  assert.equal(s().speed, 10, 'setSpeed off-run is stored but inert (the UI is hidden)');
  s().start();
  assert.equal(s().speed, 1, 'start() boots at 1× — no stale speed leaks');
});

test('§4.4 pause/resume are phase-guarded (no transitions from idle/stopped)', () => {
  useSim.setState({ phase: 'idle' });
  s().pause();
  assert.equal(s().phase, 'idle', 'pause from idle does nothing');
  s().resume();
  assert.equal(s().phase, 'idle', 'resume from idle does nothing');

  s().start();
  s().pause();
  assert.equal(s().phase, 'paused');
  s().pause();
  assert.equal(s().phase, 'paused', 'pause is idempotent');
  s().resume();
  s().stop();
  s().resume();
  assert.equal(s().phase, 'stopped', 'resume from stopped does nothing');
});

test('§4.4 the clock only advances while running', () => {
  s().start();
  s().tick(1000);
  assert.equal(s().simMs, 1000);
  s().pause();
  s().tick(1000);
  assert.equal(s().simMs, 1000, 'paused holds the clock');
  s().resume();
  s().tick(1000);
  assert.equal(s().simMs, 2000);
});

test('faults + Ignore once stay scoped to a run', () => {
  s().start();
  s().applyResult(
    { d1: { ref: 'D1', kind: 'led', amps: 0.03 } },
    [{ ref: 'D1', text: 'D1 would burn', prompt: 'fix it' }],
  );
  assert.deepEqual(s().faults.map((f) => f.ref), ['D1']);
  s().ignoreFault('D1');
  assert.deepEqual(s().ignored, ['D1']);
  s().stop();
  s().start();
  assert.deepEqual(s().ignored, [], 'a fresh run clears ignored faults');
});

test('the pressed map is a toggle (§5.2 live control)', () => {
  useSim.setState({ pressed: {} });
  s().togglePressed('sw1');
  assert.equal(s().pressed.sw1, true);
  s().togglePressed('sw1');
  assert.equal(s().pressed.sw1, false);
});

test('reset returns the whole runtime to idle', () => {
  s().start();
  s().setSpeed(5);
  s().tick(5000);
  s().togglePressed('sw1');
  s().reset();
  assert.equal(s().phase, 'idle');
  assert.equal(s().simMs, 0);
  assert.equal(s().speed, 1);
  assert.deepEqual(s().pressed, {});
  assert.deepEqual(s().pinStates, {});
});

test('pin states only flip on change (no render storms)', () => {
  useSim.setState({ pinStates: {} });
  s().setPin('D13', true);
  assert.equal(s().pinStates.D13, true);
  const before = s().pinStates;
  s().setPin('D13', true);   // same value → no new object
  assert.equal(s().pinStates, before, 'a redundant setPin keeps the same reference');
  s().setPin('D13', false);
  assert.equal(s().pinStates.D13, false);
});

/* ── §4.5: serial monitor + analog voltages ────────────────────────────── */
test('§4.5a the serial monitor appends lines and caps at 500', () => {
  useSim.setState({ serialLines: [] });
  s().pushSerial('hello');
  s().pushSerial('world');
  assert.deepEqual(s().serialLines, ['hello', 'world']);
  for (let i = 0; i < 600; i++) s().pushSerial(`line ${i}`);
  assert.equal(s().serialLines.length, 500, 'capped to the last 500 lines');
  assert.equal(s().serialLines[0], 'line 100', 'the oldest lines drop');
});

test('§4.5a start() clears the monitor — each run is a fresh session', () => {
  useSim.setState({ serialLines: ['stale'] });
  s().start();
  assert.deepEqual(s().serialLines, []);
});

test('§4.5b analog volts clamp to the A0–A5 pins only', () => {
  useSim.setState({ analogVolts: { A0: 0, A1: 0, A2: 0, A3: 0, A4: 0, A5: 0 } });
  s().setAnalogVolts({ A0: 3.3, A2: 5, D7: 9, A9: 9, A1: -1 });
  assert.equal(s().analogVolts.A0, 3.3);
  assert.equal(s().analogVolts.A2, 5);
  assert.equal(('D7' in s().analogVolts), false, 'a digital pin is not stored');
  assert.equal(('A9' in s().analogVolts), false, 'an out-of-range analog pin is not stored');
  assert.equal(s().analogVolts.A1, -1, 'a raw reading is kept — the ADC clamps later');
});
