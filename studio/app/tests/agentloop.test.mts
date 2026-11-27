// The agent loop: propose → merge → verify (design checks + DC solve, before
// vs after) → fix what is still open → verify again. These tests hold the three
// real pieces against each other with no browser and no database — the
// scripted agent (server/hardware-ai.js), the server's check rules
// (server/hardware.js) and the client's merge + verification.
// Run: node --test studio/app/tests/agentloop.test.mts
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import type { Design } from '../src/canvas/model.ts';
import type { ValidationRow } from '../src/api.ts';
import { mergeProposal, proposalHasEdits } from '../src/agent.ts';
import type { Proposal } from '../src/agent.ts';
import { checkFindings, nextFixes, simScenario, simulate, verifyChange } from '../src/agentverify.ts';

const require = createRequire(import.meta.url);
const { propose } = require('../../../server/hardware-ai.js') as { propose: (p: string, ctx: { design: Design }) => Promise<Proposal> };
const { computeValidations } = require('../../../server/hardware.js') as {
  computeValidations: (d: Design) => Array<{ severity: ValidationRow['severity']; category: string; message: string; componentIds?: string[]; netIds?: string[] }>;
};

/** The rows POST /projects/:id/checks/preview returns for a design. */
const checkRows = (d: Design): ValidationRow[] => computeValidations(d).map((v, i) => ({
  id: `preview-${i}`, severity: v.severity, category: v.category, message: v.message,
  component_ids: v.componentIds || [], net_ids: v.netIds || [],
}));
const verify = (before: Design, after: Design) => verifyChange(before, after, { before: checkRows(before), after: checkRows(after) });

// An ESP32 driving an LED straight from a GPIO: no resistor, no ground.
const bareLed = (): Design => ({
  components: [
    { id: 'c1', type: 'esp32', name: 'U1', x: 0, y: 0 },
    { id: 'c2', type: 'led', name: 'LED1', x: 300, y: 0, value: 'red' },
  ],
  nets: [
    { id: 'n1', name: 'DATA', connections: [{ componentId: 'c1', pinId: 'GPIO4' }, { componentId: 'c2', pinId: 'Anode' }] },
  ],
});

const netOf = (d: Design, comp: string, pin: string) =>
  (d.nets || []).filter((n) => n.connections.some((c) => c.componentId === comp && c.pinId === pin)).map((n) => n.name);

// ── merge: disconnections ────────────────────────────────────────────────────

const emptyProposal = (): Proposal => ({
  project_requirements: {}, components: [], connections: [], power_domains: [], firmware_targets: [],
  simulation_scenarios: [], pcb_constraints: [], assumptions: [], warnings: [], unresolved_questions: [],
});

test('merge: a series insertion moves the pin — it never bridges the old net and the new', () => {
  const p: Proposal = {
    ...emptyProposal(),
    components: [{ type: 'resistor', name: 'R1', value: '150Ω' }],
    disconnections: [{ componentId: 'c2', pinId: 'Anode', net: 'DATA' }],
    connections: [
      { from: { name: 'R1', pinId: 'Pin1' }, to: { net: 'DATA' } },
      { from: { name: 'R1', pinId: 'Pin2' }, to: { componentId: 'c2', pinId: 'Anode' } },
    ],
  };
  const before = bareLed();
  const { design, tools } = mergeProposal(before, p);
  assert.deepEqual(netOf(design, 'c2', 'Anode'), ['R1-to-LED1'], 'the anode sits on exactly one net');
  const r1 = design.components!.find((c) => c.name === 'R1')!;
  assert.deepEqual(netOf(design, r1.id, 'Pin1'), ['DATA']);
  assert.deepEqual(netOf(design, r1.id, 'Pin2'), ['R1-to-LED1']);
  assert.deepEqual(netOf(design, 'c1', 'GPIO4'), ['DATA'], 'the controller pin is untouched');
  assert.ok(tools.some((t) => t.kind === 'unwire' && /LED1:Anode off DATA/.test(t.label)));
  assert.equal(before.nets![0].connections.length, 2, 'the input design is not mutated');
});

test('merge: disconnections are forgiving and tidy', () => {
  const base = bareLed();
  // Unknown part / unknown net / pin not on that net: nothing happens, nothing throws.
  for (const dc of [{ componentId: 'nope', net: 'DATA' }, { componentId: 'c2', net: 'NOPE' }, { componentId: 'c2', pinId: 'Cathode', net: 'DATA' }]) {
    const { design, tools } = mergeProposal(base, { ...emptyProposal(), disconnections: [dc] });
    assert.deepEqual(design.nets, base.nets);
    assert.equal(tools.length, 0);
  }
  // Without a pinId every connection the part has on the net is lifted; a
  // net the lift empties is removed rather than left as a dangling name.
  const solo: Design = { components: base.components, nets: [{ id: 'n9', name: 'LONE', connections: [{ componentId: 'c2' }, { componentId: 'c2', pinId: 'Anode' }] }] };
  const { design } = mergeProposal(solo, { ...emptyProposal(), disconnections: [{ name: 'LED1', net: 'lone' }] });
  assert.deepEqual(design.nets, []);
  assert.equal(proposalHasEdits({ ...emptyProposal(), disconnections: [{ componentId: 'c2', net: 'DATA' }] }), true);
  assert.equal(proposalHasEdits(emptyProposal()), false);
});

// ── the simulation scenario ─────────────────────────────────────────────────

const withGround = (): Design => {
  const d = bareLed();
  d.nets!.push({ id: 'n2', name: 'GND', connections: [{ componentId: 'c1', pinId: 'GND' }, { componentId: 'c2', pinId: 'Cathode' }] });
  return d;
};

test('scenario: named rails and the controller\'s LED pins become sources — and it says so', () => {
  const scn = simScenario(withGround());
  assert.deepEqual(scn.pinSources, [{ comp: 'c1', pin: 'GPIO4', volts: 3.3 }], 'an ESP32 drives 3.3 V');
  assert.ok(scn.assumptions.some((a) => /net GND is the 0 V reference/.test(a)));
  assert.ok(scn.assumptions.some((a) => /U1:GPIO4 driven HIGH \(3\.3 V\)/.test(a)));
  assert.equal(scn.supply, 3.3);
  // An Arduino is a 5 V board; a pin that feeds no LED is left alone.
  const uno: Design = {
    components: [{ id: 'u', type: 'arduino-uno', name: 'U1', x: 0, y: 0 }, { id: 's', type: 'dht22', name: 'U2', x: 0, y: 0 }, { id: 'l', type: 'led', name: 'LED1', x: 0, y: 0 }, { id: 'r', type: 'resistor', name: 'R1', value: '220', x: 0, y: 0 }],
    nets: [
      { id: 'a', name: 'SENSE', connections: [{ componentId: 'u', pinId: 'D2' }, { componentId: 's', pinId: 'DATA' }] },
      { id: 'b', name: 'DRIVE', connections: [{ componentId: 'u', pinId: 'D13' }, { componentId: 'r', pinId: 'Pin1' }] },
      { id: 'c', name: 'R1-to-LED1', connections: [{ componentId: 'r', pinId: 'Pin2' }, { componentId: 'l', pinId: 'Anode' }] },
      { id: 'd', name: '5V', connections: [{ componentId: 's', pinId: 'VCC' }] },
    ],
  };
  const s2 = simScenario(uno);
  assert.deepEqual(s2.pinSources, [{ comp: 'u', pin: 'D13', volts: 5 }], 'through the resistor to the LED; D2 feeds a sensor');
  assert.ok(s2.assumptions.some((a) => /net 5V sits at 5 V/.test(a)));
  assert.equal(s2.supply, 5);
  // A board that already carries a ground part and a supply needs no stand-ins.
  const bench: Design = {
    components: [{ id: 'v', type: 'generic', name: '5V Supply', value: '5V', x: 0, y: 0 }, { id: 'g', type: 'generic', name: 'GND', x: 0, y: 0 }, { id: 'r', type: 'resistor', name: 'R1', value: '150', x: 0, y: 0 }, { id: 'l', type: 'led', name: 'LED1', value: 'red', x: 0, y: 0 }],
    nets: [
      { id: 'a', name: 'VCC', connections: [{ componentId: 'v' }, { componentId: 'r', pinId: 'Pin1' }] },
      { id: 'b', name: 'MID', connections: [{ componentId: 'r', pinId: 'Pin2' }, { componentId: 'l', pinId: 'Anode' }] },
      { id: 'c', name: 'GND', connections: [{ componentId: 'g' }, { componentId: 'l', pinId: 'Cathode' }] },
    ],
  };
  const s3 = simScenario(bench);
  assert.equal(s3.design.components!.length, 4, 'no virtual parts');
  assert.deepEqual(s3.assumptions, []);
  const rep = simulate(bench);
  assert.equal(rep.ran, true);
  assert.equal(rep.readings[0].text, 'LED1 lights at 20 mA');   // (5 − 2) / 150 Ω — the model's nominal point
  assert.deepEqual(rep.findings, []);
});

test('simulate: an LED with nothing limiting its current is an error with a sized remedy', () => {
  const rep = simulate(withGround());
  assert.equal(rep.ran, true);
  assert.equal(rep.findings.length, 1);
  const f = rep.findings[0];
  assert.equal(f.severity, 'error');
  assert.match(f.text, /LED1 would burn — nothing limits its current \(limit 20 mA\)\. It needs a series resistor of at least 68 Ω\./);
  assert.match(f.fix!, /^Fix: LED LED1 is overcurrent \(limit 20 mA\) — insert a series resistor of at least 68 Ω\.$/);
  assert.doesNotMatch(f.text, /e\+\d/, 'never the raw exponential current');
});

test('simulate: an open leg is named, and only an open cathode offers the ground remedy', () => {
  const rep = simulate(bareLed());
  assert.equal(rep.ran, false, 'nothing to solve without a return path');
  assert.match(rep.findings[0].text, /LED1 can never light — its cathode is not connected/);
  assert.equal(rep.findings[0].remedy, 'ground');
  const anodeOpen: Design = { components: bareLed().components, nets: [{ id: 'n', name: 'GND', connections: [{ componentId: 'c2', pinId: 'Cathode' }] }] };
  const f = simulate(anodeOpen).findings[0];
  assert.match(f.text, /its anode is not connected/);
  assert.equal(f.fix, undefined, 'the agent cannot guess what should drive it');
  assert.deepEqual(simulate({ components: [], nets: [] }), { ran: false, reason: 'The board is empty.', assumptions: [], readings: [], findings: [] });
});

// ── before vs after ─────────────────────────────────────────────────────────

test('checkFindings: info rows are not findings; only the remediable families carry a fix', () => {
  const rows: ValidationRow[] = [
    { id: '1', severity: 'info', category: 'summary', message: '2 components and 1 nets analyzed.' },
    { id: '2', severity: 'warning', category: 'power', message: 'No ground (GND) net found — connect all modules to a common ground.' },
    { id: '3', severity: 'warning', category: 'power', message: 'No power rail (VCC / 3V3 / 5V) net found.' },
    { id: '4', severity: 'warning', category: 'protection', message: 'LED on net "DATA" has no series resistor — add one to limit current.', component_ids: ['c2'] },
    { id: '5', severity: 'error', category: 'pins', message: 'Controller pin GPIO4 is on multiple nets (A, B) — short risk.' },
  ];
  const f = checkFindings(rows);
  assert.deepEqual(f.map((x) => x.remedy), ['ground', 'power', 'series|c2', undefined]);
  assert.equal(f[3].fix, undefined, 'a pin short has no scripted remedy — no button that would do nothing');
  assert.ok(f.slice(0, 3).every((x) => x.fix === `Fix: ${x.text}`));
  assert.deepEqual(checkFindings(null), []);
});

test('verifyChange: sorts findings into resolved / introduced / remaining', () => {
  const before = bareLed();
  const after = withGround();
  const rep = verify(before, after);
  assert.equal(rep.checksRan, true);
  assert.ok(rep.resolved.some((f) => /No ground/.test(f.text)));
  assert.ok(rep.resolved.some((f) => /can never light/.test(f.text)));
  assert.deepEqual(rep.introduced.map((f) => f.key), ['sim|overcurrent|c2'], 'grounding the LED exposes the missing resistor');
  assert.ok(rep.remaining.some((f) => /LED on net "DATA" has no series resistor/.test(f.text)));
  assert.equal(rep.clean, false);
  // Without the check rows the simulation half still reports.
  const simOnly = verifyChange(before, after, null);
  assert.equal(simOnly.checksRan, false);
  assert.deepEqual(simOnly.introduced.map((f) => f.key), ['sim|overcurrent|c2']);
});

test('nextFixes: errors first, one fix per remedy, capped', () => {
  const rep = verify(bareLed(), withGround());
  const next = nextFixes(rep);
  assert.equal(next[0].key, 'sim|overcurrent|c2', 'the error leads');
  // The solver's overcurrent and the check's "no series resistor" are one
  // remedy for one LED — offering both would insert two resistors.
  assert.equal(next.filter((f) => f.remedy === 'series|c2').length, 1);
  assert.ok(next.some((f) => f.remedy === 'power'));
  assert.equal(nextFixes(rep, 1).length, 1);
});

// ── the loop itself ─────────────────────────────────────────────────────────

/** Follow the first offered fix until nothing with a remedy is open. */
async function runLoop(start: Design, max = 8) {
  let design = start;
  let report = verify(design, design);
  const turns: Array<{ prompt: string; introduced: string[] }> = [];
  for (let i = 0; i < max; i++) {
    const fix = nextFixes(report)[0];
    if (!fix) break;
    const proposal = await propose(fix.fix!, { design });
    assert.equal(proposalHasEdits(proposal), true, `"${fix.fix}" must change the board, got: ${proposal.summary}`);
    const merged = mergeProposal(design, proposal).design;
    report = verify(design, merged);
    assert.ok(report.resolved.some((f) => f.key === fix.key), `turn ${i + 1}: "${fix.fix}" did not resolve its own finding`);
    turns.push({ prompt: fix.fix!, introduced: report.introduced.map((f) => f.key) });
    design = merged;
  }
  return { design, report, turns };
}

test('the loop converges: a bare LED on a GPIO ends grounded, current-limited and clean', async () => {
  const { design, report, turns } = await runLoop(bareLed());
  assert.ok(turns.length >= 2 && turns.length <= 4, `turns: ${turns.map((t) => t.prompt).join(' | ')}`);
  assert.equal(report.clean, true, JSON.stringify([...report.introduced, ...report.remaining].map((f) => f.text)));
  assert.equal(report.sim.ran, true);
  assert.match(report.sim.readings[0].text, /^LED1 lights at (1\d|20) mA$/, 'within the 20 mA limit, bright enough to see');
  // Exactly one resistor, in series between the GPIO and the anode.
  const resistors = design.components!.filter((c) => c.type === 'resistor');
  assert.equal(resistors.length, 1);
  assert.equal(resistors[0].value, '68Ω', '(3.3 − 2) / 20 mA → the next E12 value up');
  assert.deepEqual(netOf(design, 'c1', 'GPIO4'), netOf(design, resistors[0].id, 'Pin1'));
  assert.deepEqual(netOf(design, resistors[0].id, 'Pin2'), netOf(design, 'c2', 'Anode'));
  assert.deepEqual(netOf(design, 'c2', 'Cathode'), ['GND']);
  // No pin ended up on two nets.
  const seen = new Map<string, number>();
  for (const n of design.nets!) for (const c of n.connections) seen.set(`${c.componentId}|${c.pinId}`, (seen.get(`${c.componentId}|${c.pinId}`) || 0) + 1);
  assert.ok([...seen.values()].every((v) => v === 1), JSON.stringify([...seen]));
});

test('the loop is deterministic and stops on a clean board', async () => {
  const a = await runLoop(bareLed());
  const b = await runLoop(bareLed());
  assert.deepEqual(a.turns, b.turns);
  const again = await runLoop(a.design);
  assert.equal(again.turns.length, 0, 'nothing left to fix');
});

test('"Add an LED" on a grounded board verifies clean in one pass', async () => {
  const start: Design = {
    components: [{ id: 'c1', type: 'esp32', name: 'U1', x: 0, y: 0 }],
    nets: [
      { id: 'n1', name: 'GND', connections: [{ componentId: 'c1', pinId: 'GND' }] },
      { id: 'n2', name: '3V3', connections: [{ componentId: 'c1', pinId: '3V3' }] },
    ],
  };
  const proposal = await propose('Add an LED', { design: start });
  const merged = mergeProposal(start, proposal).design;
  const rep = verify(start, merged);
  assert.deepEqual(rep.introduced, [], JSON.stringify(rep.introduced.map((f) => f.text)));
  assert.equal(rep.clean, true);
  assert.match(rep.sim.readings[0].text, /^LED1 (lights|is dim) at \d+(\.\d)? mA$/);   // (3.3 − ~1.9)/150 ≈ 9 mA
  assert.deepEqual(nextFixes(rep), []);
});
