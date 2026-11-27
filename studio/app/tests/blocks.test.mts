// The block set vs the codegen: every block the Code view's toolbox offers must
// be defined, and must generate an Arduino statement from its own default
// field values. This is the test that catches a block added to one side only
// (a toolbox entry with no codegen case, or a codegen case nobody can drag).
// Run: node --test studio/app/tests/blocks.test.mts
import test from 'node:test';
import assert from 'node:assert/strict';
import { TOOLBOX, UNO_BLOCKS } from '../src/canvas/blocks.ts';
import { blocksToCpp } from '../src/canvas/codegen.ts';

interface Arg { type: string; name?: string; options?: Array<[string, string]>; value?: number; text?: string }

/** The field values Blockly would save for a freshly dragged block. */
function defaultFields(def: { args0?: Arg[] }): Record<string, unknown> {
  const fields: Record<string, unknown> = {};
  for (const a of def.args0 || []) {
    if (!a.name) continue;
    if (a.type === 'field_dropdown') fields[a.name] = a.options![0][1];
    else if (a.type === 'field_number') fields[a.name] = a.value;
    else if (a.type === 'field_input') fields[a.name] = a.text;
  }
  return fields;
}

const programWith = (loop: { type: string; fields: Record<string, unknown> }) => ({
  blocks: { blocks: [{ type: 'uno_program', inputs: { LOOP: { block: loop } } }] },
});

test('the toolbox offers exactly the defined blocks', () => {
  const offered = TOOLBOX.contents.map((c) => c.type).sort();
  const defined = UNO_BLOCKS.map((b) => b.type).sort();
  assert.deepEqual(offered, defined);
  assert.equal(new Set(defined).size, defined.length, 'no duplicate block types');
});

test('every statement block generates code from its default fields', () => {
  const statements = UNO_BLOCKS.filter((b) => b.type !== 'uno_program');
  assert.ok(statements.length >= 7, 'pin mode, digital/analog write, delay and the three serial blocks');
  for (const def of statements) {
    const r = blocksToCpp(programWith({ type: def.type, fields: defaultFields(def as { args0?: Arg[] }) }));
    assert.equal(r.ok, true, `${def.type}: ${r.error}`);
    assert.doesNotMatch(r.cpp, /undefined|NaN/, `${def.type} emitted a real statement`);
  }
});

test('every dropdown option of every block is understood by the codegen', () => {
  for (const def of UNO_BLOCKS.filter((b) => b.type !== 'uno_program')) {
    const args = ((def as { args0?: Arg[] }).args0 || []);
    for (const a of args.filter((x) => x.type === 'field_dropdown')) {
      for (const [, value] of a.options!) {
        const fields = { ...defaultFields(def as { args0?: Arg[] }), [a.name!]: value };
        // analog-read needs an A-pin and PWM a D-pin — those pickers only offer valid pins.
        const r = blocksToCpp(programWith({ type: def.type, fields }));
        assert.equal(r.ok, true, `${def.type} ${a.name}=${value}: ${r.error}`);
      }
    }
  }
});

test('the PWM picker stores its label; the sketch still gets the bare pin', () => {
  const pwm = UNO_BLOCKS.find((b) => b.type === 'uno_analog_write') as { args0: Arg[] };
  const first = pwm.args0[0].options![0];
  assert.match(first[1], /\(PWM\)$/, 'the saved value carries the label (older programs rely on it)');
  const r = blocksToCpp(programWith({ type: 'uno_analog_write', fields: { PIN: first[1], DUTY: 128 } }));
  assert.match(r.cpp, /analogWrite\(3, 128\);/);
  assert.deepEqual(r.drivePins, ['D3']);
});
