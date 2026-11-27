// The agent's verify step, made real: before the user approves a proposed
// change, hold the board as it is against the board as it would be — the
// design checks (server rules, run dry on both) and a DC solve of each — and
// say what the change resolves, what it introduces and what stays open.
// Findings the scripted agent has a remedy for carry the `Fix: …` prompt that
// sends them round again: propose → verify → apply → fix → verify.
//
// Pure + deterministic (no React, no fetch): the dock supplies the check rows.

import { listComps, listNets, refdesMap } from './canvas/model.ts';
import type { CComp, CNet, Design } from './canvas/model.ts';
import { roleOf, solveDc } from './canvas/solver.ts';
import type { PinSource } from './canvas/solver.ts';
import { LED_IF, ledBrightness, resistorHeat, resistorSuggestion } from './canvas/partstate.ts';
import type { ValidationRow } from './api';

export interface Finding {
  key: string;                       // identity across before/after
  source: 'check' | 'sim';
  severity: 'error' | 'warning';
  text: string;
  fix?: string;                      // the prompt that remedies it, when the agent has one
  remedy?: string;                   // what the fix does — two findings with one remedy need one fix
}

export interface SimReading { ref: string; text: string; tone: 'ok' | 'muted' | 'bad' }

export interface SimReport {
  ran: boolean;
  reason?: string;                   // why the solver could not run (ran = false)
  assumptions: string[];             // what the scenario took as given
  readings: SimReading[];            // per-LED outcome
  findings: Finding[];
}

export interface VerifyReport {
  checksRan: boolean;
  sim: SimReport;
  resolved: Finding[];               // open before, gone after
  introduced: Finding[];             // new with this change
  remaining: Finding[];              // open before and after
  clean: boolean;                    // nothing open after the change
}

// ── the simulation scenario ─────────────────────────────────────────────────
// The solver's world is parts: a ground part, a supply part, an MCU whose
// firmware drives its pins. A board the agent drafts is usually described by
// its NET names instead (GND, 3V3) around a controller with no program yet.
// The scenario bridges the two with the least it can assume, and says so:
//   · a net named GND / a controller's GND pin is the 0 V reference,
//   · a net named 5V / 3V3 / VCC (or a controller's supply pin) sits at that
//     voltage,
//   · a controller pin that feeds an LED is driven HIGH — the case that
//     matters for "would this LED survive / light".

const GND_RE = /^(gnd|ground|vss|0v)$/i;
const CTRL_TYPE_RE = /^(esp32|esp8266|arduino|rp2040|stm32)/i;

const isController = (c: CComp): boolean => roleOf(c) === 'mcu' || CTRL_TYPE_RE.test(String(c.type || ''));
const logicVolts = (c: CComp): number => (/esp32|esp8266|rp2040|stm32/i.test(`${c.type} ${c.name}`) ? 3.3 : 5);

/** A rail's voltage from its name: '5V' 5, '3V3'/'3.3V' 3.3, VCC/VDD/VIN the board's logic level. */
function railVolts(name: string, logic: number): number | null {
  const s = String(name || '').trim().toLowerCase().replace(/^\+/, '');
  if (/^(vcc|vdd|vin|power)$/.test(s)) return logic;
  const m3 = /^(\d+)v(\d+)$/.exec(s);
  if (m3) return parseFloat(`${m3[1]}.${m3[2]}`);
  const m = /^(\d+(?:\.\d+)?)v$/.exec(s);
  return m ? parseFloat(m[1]) : null;
}

const fmtVolts = (v: number): string => `${Number.isInteger(v) ? v : v.toFixed(1)} V`;

export interface Scenario { design: Design; pinSources: PinSource[]; assumptions: string[]; supply: number }

export function simScenario(design: Design | undefined): Scenario {
  const comps = listComps(design);
  const nets: CNet[] = listNets(design).map((n) => ({ ...n, connections: [...(n.connections || [])] }));
  const byId = new Map(comps.map((c) => [c.id, c]));
  const ctrl = comps.find(isController);
  const logic = ctrl ? logicVolts(ctrl) : 5;
  const extra: CComp[] = [];
  const pinSources: PinSource[] = [];
  const assumptions: string[] = [];
  const grounded = new Set<string>();   // net ids at 0 V
  const sourced = new Set<string>();    // net ids held by a source (one per net)
  let supply = 0;

  const rolesOn = (n: CNet) => n.connections.map((cn) => byId.get(cn.componentId)).filter(Boolean).map((c) => roleOf(c!));
  for (const n of nets) {
    const roles = rolesOn(n);
    if (roles.includes('ground')) grounded.add(n.id);
    if (roles.includes('supply') || roles.includes('rail')) sourced.add(n.id);
  }

  // Named rails with no part behind them.
  for (const n of nets) {
    const name = String(n.name || '');
    if (GND_RE.test(name) && !grounded.has(n.id)) {
      const id = `~sim-gnd-${n.id}`;
      extra.push({ id, type: 'ground', name: 'GND', x: 0, y: 0 });
      n.connections.push({ componentId: id });
      grounded.add(n.id);
      assumptions.push(`net ${name} is the 0 V reference`);
      continue;
    }
    const v = railVolts(name, logic);
    if (v !== null && v > 0 && !sourced.has(n.id) && !grounded.has(n.id)) {
      const id = `~sim-rail-${n.id}`;
      extra.push({ id, type: 'supply', name: `${v}V Supply`, value: `${v}V`, x: 0, y: 0 });
      n.connections.push({ componentId: id });
      sourced.add(n.id);
      supply = Math.max(supply, v);
      assumptions.push(`net ${name} sits at ${fmtVolts(v)}`);
    }
  }

  // The controller's own pins: supply pins hold their nets, and a signal pin
  // that feeds an LED (directly or through resistors) is driven HIGH.
  if (ctrl) {
    const twoPin = (c: CComp) => { const r = roleOf(c); return r === 'resistor' || r === 'switch'; };
    const netsOf = (id: string) => nets.filter((n) => n.connections.some((cn) => cn.componentId === id));
    const feedsLed = (start: CNet): boolean => {
      const seen = new Set<string>([start.id]);
      let frontier = [start];
      for (let hop = 0; hop < 3 && frontier.length; hop++) {
        const next: CNet[] = [];
        for (const n of frontier) {
          for (const cn of n.connections) {
            const c = byId.get(cn.componentId);
            if (!c || c.id === ctrl.id) continue;
            const r = roleOf(c);
            if (r === 'led' || r === 'diode') return true;
            if (!twoPin(c)) continue;
            for (const m of netsOf(c.id)) {
              if (seen.has(m.id) || grounded.has(m.id) || sourced.has(m.id)) continue;
              seen.add(m.id);
              next.push(m);
            }
          }
        }
        frontier = next;
      }
      return false;
    };
    const driven: string[] = [];
    for (const n of nets) {
      for (const cn of n.connections) {
        if (cn.componentId !== ctrl.id || !cn.pinId) continue;
        const pin = String(cn.pinId);
        if (GND_RE.test(pin)) {
          if (!grounded.has(n.id) && !sourced.has(n.id)) {
            pinSources.push({ comp: ctrl.id, pin, volts: 0 });
            grounded.add(n.id);
          }
          continue;
        }
        if (grounded.has(n.id) || sourced.has(n.id)) continue;
        const rail = railVolts(pin, logic);
        if (rail !== null && rail > 0) {
          pinSources.push({ comp: ctrl.id, pin, volts: rail });
          sourced.add(n.id);
          supply = Math.max(supply, rail);
          continue;
        }
        if (feedsLed(n)) {
          pinSources.push({ comp: ctrl.id, pin, volts: logic });
          sourced.add(n.id);
          supply = Math.max(supply, logic);
          driven.push(`${ctrl.name}:${pin}`);
        }
      }
    }
    if (driven.length) assumptions.push(`${driven.join(', ')} driven HIGH (${fmtVolts(logic)})`);
  }

  // Supply parts already on the board set the scale for resistor suggestions.
  for (const c of comps) {
    const r = roleOf(c);
    if (r !== 'supply' && r !== 'rail') continue;
    const m = /([+-]?\d+(?:\.\d+)?)\s*v/i.exec(`${c.value || ''} ${c.name || ''}`);
    if (m) supply = Math.max(supply, parseFloat(m[1]));
  }

  return {
    design: { ...(design || {}), components: [...comps, ...extra], nets },
    pinSources,
    assumptions,
    supply: supply || logic,
  };
}

/** Part labels for the report: the part's own name (what the agent and the
    user call it) when it is unique on the board, its refdes otherwise. */
function labelMap(comps: CComp[]): Map<string, string> {
  const refs = refdesMap(comps);
  const count = new Map<string, number>();
  for (const c of comps) count.set(c.name, (count.get(c.name) || 0) + 1);
  return new Map(comps.map((c) => [c.id, c.name && count.get(c.name) === 1 ? c.name : (refs.get(c.id) || c.id)]));
}

const fmtMa = (amps: number): string => {
  const ma = amps * 1000;
  return `${ma >= 10 ? Math.round(ma) : ma.toFixed(1)} mA`;
};

export function simulate(design: Design | undefined): SimReport {
  const comps = listComps(design);
  const leds = comps.filter((c) => roleOf(c) === 'led');
  const labels = labelMap(comps);
  const findings: Finding[] = [];
  const readings: SimReading[] = [];

  // An LED with an open leg can never light, whatever the solver says about
  // the rest of the board — and an open cathode has a remedy (ground).
  const open = new Set<string>();
  for (const led of leds) {
    const pins = listNets(design).flatMap((n) => (n.connections || [])
      .filter((cn) => cn && cn.componentId === led.id).map((cn) => ({ net: n.id, pin: String(cn.pinId || '') })));
    if (new Set(pins.map((p) => p.net)).size >= 2) continue;
    open.add(led.id);
    const ref = labels.get(led.id)!;
    const hasCathode = pins.some((p) => /cathode|^k$/i.test(p.pin));
    const hasAnode = pins.some((p) => /anode|^a$/i.test(p.pin));
    const leg = !pins.length ? 'it is not wired' : !hasCathode && hasAnode ? 'its cathode is not connected' : !hasAnode && hasCathode ? 'its anode is not connected' : 'only one leg is connected';
    const f: Finding = { key: `sim|open|${led.id}`, source: 'sim', severity: 'warning', text: `${ref} can never light — ${leg}.` };
    if (hasAnode && !hasCathode) {
      f.fix = `Fix: LED ${ref} stays off — it has no return path to ground (GND).`;
      f.remedy = 'ground';
    }
    findings.push(f);
  }

  if (!comps.length) return { ran: false, reason: 'The board is empty.', assumptions: [], readings, findings };

  const scn = simScenario(design);
  const r = solveDc(scn.design, labels, { pinSources: scn.pinSources });
  if (!r.ok) {
    return { ran: false, reason: r.reason, assumptions: scn.assumptions, readings, findings };
  }

  const byLabel = new Map(comps.map((c) => [labels.get(c.id)!, c]));
  const seen = new Set<string>();
  for (const d of r.devices) {
    const comp = byLabel.get(d.ref);
    if (!comp || d.kind !== 'led') continue;
    seen.add(comp.id);
    const st = ledBrightness(d.amps).state;
    if (st === 'overcurrent') {
      // A junction straight across a rail solves to an absurd exponential
      // current — say what that means instead of printing the number.
      const unlimited = d.amps > 2;
      const ohms = resistorSuggestion(scn.supply, 2, LED_IF);
      const limit = `limit ${Math.round(LED_IF * 1000)} mA`;
      const need = ohms ? ` It needs a series resistor of at least ${ohms} Ω.` : '';
      const text = unlimited
        ? `${d.ref} would burn — nothing limits its current (${limit}).${need}`
        : `${d.ref} would burn: ${fmtMa(d.amps)} (${limit}).${need}`;
      // The finding carries the detail; the readout stays a one-line reading.
      readings.push({ ref: d.ref, text: unlimited ? `${d.ref}: current not limited` : `${d.ref} at ${fmtMa(d.amps)} — over the ${limit}`, tone: 'bad' });
      findings.push({
        key: `sim|overcurrent|${comp.id}`,
        source: 'sim',
        severity: 'error',
        text,
        fix: `Fix: LED ${d.ref} is overcurrent${unlimited ? '' : ` at ${fmtMa(d.amps)}`} (${limit}) — insert a series resistor${ohms ? ` of at least ${ohms} Ω` : ''}.`,
        remedy: `series|${comp.id}`,
      });
    } else if (st === 'off') {
      readings.push({ ref: d.ref, text: `${d.ref} is off (no current in this scenario)`, tone: 'muted' });
    } else {
      readings.push({ ref: d.ref, text: `${d.ref} ${st === 'dim' ? 'is dim' : 'lights'} at ${fmtMa(d.amps)}`, tone: 'ok' });
    }
  }
  for (const led of leds) {
    if (seen.has(led.id) || open.has(led.id)) continue;
    readings.push({ ref: labels.get(led.id)!, text: `${labels.get(led.id)} is not in a solvable loop`, tone: 'muted' });
  }
  for (const pc of r.partCurrents) {
    const comp = byLabel.get(pc.ref);
    if (!comp || !pc.ohms) continue;
    const heat = resistorHeat(pc.amps, pc.ohms);
    if (heat.state === 'normal') continue;
    findings.push({
      key: `sim|heat|${comp.id}`,
      source: 'sim',
      severity: heat.state === 'overload' ? 'error' : 'warning',
      text: `${pc.ref} dissipates ${Math.round(heat.watts * 1000)} mW — over its ¼ W rating.`,
    });
  }
  return { ran: true, assumptions: scn.assumptions, readings, findings };
}

// ── design checks → findings ────────────────────────────────────────────────

/** Warning/error check rows as findings; the two families the scripted agent
    can remedy (missing rails, an LED with no series resistor) carry a fix. */
export function checkFindings(rows: ValidationRow[] | null | undefined): Finding[] {
  const out: Finding[] = [];
  for (const row of rows || []) {
    if (row.severity !== 'error' && row.severity !== 'warning') continue;
    const f: Finding = { key: `check|${row.category}|${row.message}`, source: 'check', severity: row.severity, text: row.message };
    if (row.category === 'power') {
      f.fix = `Fix: ${row.message}`;
      f.remedy = /ground|gnd/i.test(row.message) ? 'ground' : 'power';
    } else if (row.category === 'protection') {
      f.fix = `Fix: ${row.message}`;
      const led = (row.component_ids || [])[0];
      f.remedy = led ? `series|${led}` : `series|${row.message}`;
    }
    out.push(f);
  }
  return out;
}

// ── before vs after ─────────────────────────────────────────────────────────

export function verifyChange(
  before: Design | undefined,
  after: Design | undefined,
  checks: { before: ValidationRow[]; after: ValidationRow[] } | null,
): VerifyReport {
  const sim = simulate(after);
  const was = [...checkFindings(checks?.before), ...simulate(before).findings];
  const now = [...checkFindings(checks?.after), ...sim.findings];
  const wasKeys = new Set(was.map((f) => f.key));
  const nowKeys = new Set(now.map((f) => f.key));
  const introduced = now.filter((f) => !wasKeys.has(f.key));
  const remaining = now.filter((f) => wasKeys.has(f.key));
  return {
    checksRan: !!checks,
    sim,
    resolved: was.filter((f) => !nowKeys.has(f.key)),
    introduced,
    remaining,
    clean: now.length === 0,
  };
}

/** What to fix next once the change is applied: findings with a remedy,
    errors first, one per remedy, at most `max`. */
export function nextFixes(report: VerifyReport, max = 3): Finding[] {
  const open = [...report.introduced, ...report.remaining].filter((f) => f.fix);
  const ordered = [...open.filter((f) => f.severity === 'error'), ...open.filter((f) => f.severity !== 'error')];
  const seen = new Set<string>();
  const out: Finding[] = [];
  for (const f of ordered) {
    const k = f.remedy || f.fix!;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(f);
    if (out.length >= max) break;
  }
  return out;
}
