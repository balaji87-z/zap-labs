// Blocks → Arduino C++ codegen (P12b, plan §6). The Blockly workspace saves
// plain JSON; this walker turns it into the sketch the compile service builds.
// Pure + deterministic — the same blocks always make the same sketch.
// Unknown blocks refuse honestly (they never invent a statement).

export interface BlockNode {
  type: string;
  fields?: Record<string, unknown>;
  inputs?: Record<string, { block?: BlockNode } | undefined>;
  next?: { block?: BlockNode };
}
/** The workspace document. `blocks` is the block array when the document is a
 *  raw Blockly serialization save (design.meta.blocks), or the wrapper
 *  { languageVersion, blocks: [...] } when the WorkspaceJson nesting is kept —
 *  both reach blocksToCpp and both are handled (codegen.test.mts covers each). */
export interface WorkspaceJson {
  languageVersion?: number;
  blocks?: BlockNode[] | { languageVersion?: number; blocks?: BlockNode[] };
}

export interface GenResult {
  ok: boolean;
  cpp: string;
  error?: string;
  /** The pins the program drives (D0–D13) — the worker polls exactly these. */
  drivePins: string[];
}

const PIN_RE = /^(D([0-9]|1[0-3])|A[0-5])$/;
const pinToken = (raw: unknown): string | null => {
  const s = String(raw ?? '').trim();
  // Field dropdowns store a human label after the pin token — e.g. the PWM
  // picker's value is "D3 (PWM)". Keep the pin symbol, drop the suffix (P13).
  const base = s.replace(/\s*\([^)]*\)\s*$/, '');
  if (PIN_RE.test(base)) return base;
  if (/^[0-9]|1[0-3]$/.test(base)) return `D${base}`;
  return null;
};
/** The C++ pin symbol: D-pins are bare numbers, A-pins their own macro. */
const pinSym = (tok: string): string => (tok.startsWith('D') ? tok.slice(1) : tok);
const MODES = ['INPUT', 'OUTPUT', 'INPUT_PULLUP'];
const LEVELS = ['HIGH', 'LOW'];

/** Walk a next-chain of statement blocks into C++ lines. */
function genSequence(block: BlockNode | undefined, depth: number, drivePins: Set<string>, errors: string[]): string[] {
  const lines: string[] = [];
  let cur: BlockNode | undefined = block;
  const pad = '  '.repeat(depth + 1);
  let hops = 0;
  while (cur && hops++ < 200) {
    const f = cur.fields || {};
    switch (cur.type) {
      case 'uno_pin_mode': {
        const t = pinToken(f.PIN);
        const mode = MODES.includes(String(f.MODE)) ? String(f.MODE) : null;
        if (!t || !mode) { errors.push(`pinMode block: pin "${f.PIN ?? '?'}" or mode "${f.MODE ?? '?'}" is not understood`); break; }
        lines.push(`${pad}pinMode(${pinSym(t)}, ${mode});`);
        if (mode === 'OUTPUT') drivePins.add(t);
        break;
      }
      case 'uno_digital_write': {
        const t = pinToken(f.PIN);
        const level = LEVELS.includes(String(f.VALUE)) ? String(f.VALUE) : null;
        if (!t || !level) { errors.push(`digitalWrite block: pin "${f.PIN ?? '?'}" or value "${f.VALUE ?? '?'}" is not understood`); break; }
        lines.push(`${pad}digitalWrite(${pinSym(t)}, ${level});`);
        drivePins.add(t);
        break;
      }
      case 'uno_delay': {
        const ms = Number(f.MS);
        if (!Number.isFinite(ms) || ms < 0) { errors.push(`delay block: "${f.MS ?? '?'}" is not a number of milliseconds`); break; }
        lines.push(`${pad}delay(${Math.min(Math.round(ms), 60000)});`);
        break;
      }
      /* ── §4.5a: the serial monitor ─────────────────────────────────────── */
      case 'uno_serial_begin': {
        const baud = Number(f.BAUD);
        if (!Number.isFinite(baud) || baud < 300 || baud > 115200) { errors.push(`Serial.begin block: "${f.BAUD ?? '?'}" is not a baud rate (300–115200)`); break; }
        lines.push(`${pad}Serial.begin(${Math.round(baud)});`);
        break;
      }
      case 'uno_serial_print': {
        // "print ___" / "print line ___" — literal text, emitted as a C string.
        const text = String(f.TEXT ?? '');
        const ln = String(f.LINE ?? '1') === '1';   // Blockly fields are strings
        lines.push(`${pad}Serial.${ln ? 'println' : 'print'}(${JSON.stringify(text)});`);
        break;
      }
      case 'uno_serial_print_analog': {
        // "print the analog reading of A__" — the ADC the sim drives (§4.5b).
        const t = pinToken(f.PIN);
        if (!t || !t.startsWith('A')) { errors.push(`analog serial block: pin "${f.PIN ?? '?'}" is not an analog input (A0–A5)`); break; }
        const ln = String(f.LINE ?? '1') === '1';
        lines.push(`${pad}Serial.${ln ? 'println' : 'print'}(analogRead(${pinSym(t)}));`);
        break;
      }
      /* ── §4.5b: PWM outputs ────────────────────────────────────────────── */
      case 'uno_analog_write': {
        const t = pinToken(f.PIN);
        const duty = Number(f.DUTY);
        if (!t) { errors.push(`analogWrite block: pin "${f.PIN ?? '?'}" is not understood`); break; }
        if (!Number.isFinite(duty) || duty < 0 || duty > 255) { errors.push(`analogWrite block: duty "${f.DUTY ?? '?'}" is out of range (0–255)`); break; }
        lines.push(`${pad}analogWrite(${pinSym(t)}, ${Math.min(Math.round(duty), 255)});`);
        if (!t.startsWith('A')) drivePins.add(t);   // PWM rides a digital pin
        break;
      }
      default:
        errors.push(`Block "${cur.type}" has no Arduino statement yet`);
    }
    cur = cur.next?.block;
  }
  return lines;
}

/** Serialize a saved Blockly workspace JSON into the sketch. */
export function blocksToCpp(json: WorkspaceJson | null | undefined): GenResult {
  // Two shapes reach this boundary, and both are legitimate: a Blockly
  // serialization save is { languageVersion, blocks: BlockNode[] } (meta.blocks
  // as stored), while the WorkspaceJson wrapper nests one level deeper
  // ({ blocks: { blocks: [...] } }). Passing the wrapper through .blocks makes
  // a real program read as "no program block" — codegen then never compiles,
  // the MCU never runs, and the pin LEDs stay dark on Run.
  const root = json?.blocks;
  const tops = Array.isArray(root) ? root : (root?.blocks || []);
  const programs = tops.filter((b) => b.type === 'uno_program');
  if (programs.length === 0) return { ok: false, cpp: '', error: 'The blocks area holds no Arduino program block yet.', drivePins: [] };
  if (programs.length > 1) return { ok: false, cpp: '', error: 'Keep exactly one Arduino program block on the canvas.', drivePins: [] };
  const prog = programs[0];
  if (tops.length > programs.length) {
    return { ok: false, cpp: '', error: 'Loose blocks float beside the program block — attach or remove them.', drivePins: [] };
  }
  const drivePins = new Set<string>();
  const errors: string[] = [];
  const setupLines = genSequence(prog.inputs?.SETUP?.block, 0, drivePins, errors);
  const loopLines = genSequence(prog.inputs?.LOOP?.block, 0, drivePins, errors);
  if (errors.length) return { ok: false, cpp: '', error: errors[0], drivePins: [...drivePins].sort() };
  const cpp = [
    '// ZapLabs blocks → Arduino C++ (generated — edit in the Code tab)',
    '#include <Arduino.h>',
    '',
    'void setup() {',
    ...(setupLines.length ? setupLines : ['  // (empty)']),
    '}',
    '',
    'void loop() {',
    ...(loopLines.length ? loopLines : ['  // (empty)']),
    '}',
    '',
  ].join('\n');
  return { ok: true, cpp, drivePins: [...drivePins].sort() };
}

/** The starter sketch — an empty program gets the classic blink so first-run
    does something observable (delay 200 ms ≈ 2.5 Hz on the canvas). */
export const STARTER_PROGRAM: WorkspaceJson = {
  blocks: {
    languageVersion: 0,
    blocks: [
      {
        type: 'uno_program',
        inputs: {
          SETUP: { block: { type: 'uno_pin_mode', fields: { PIN: 'D13', MODE: 'OUTPUT' } } },
          LOOP: {
            block: {
              type: 'uno_digital_write', fields: { PIN: 'D13', VALUE: 'HIGH' },
              next: {
                block: {
                  type: 'uno_delay', fields: { MS: 200 },
                  next: {
                    block: {
                      type: 'uno_digital_write', fields: { PIN: 'D13', VALUE: 'LOW' },
                      next: { block: { type: 'uno_delay', fields: { MS: 200 } } },
                    },
                  },
                },
              },
            },
          },
        },
      },
    ],
  },
};
