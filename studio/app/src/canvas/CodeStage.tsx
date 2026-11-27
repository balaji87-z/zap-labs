// Code view (P12b §6): Blockly blocks → generated Arduino C++ → the P12a
// compile service → avr8js driving the board's pins during Run. The blocks
// persist in design.meta.blocks (undoable, revisioned like any edit); the hex
// is derived at compile time and lives only in the sim store (§5.2 — derived
// output is transient). ZapLabs' own block set: uno_program / pin_mode /
// digital_write / delay — the classic uint sketch vocabulary — plus the §4.5
// set: analog_write (PWM) and serial_begin / serial_print /
// serial_print_analog, whose output lands in the Serial monitor in the rail.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as Blockly from 'blockly/core';
// Blockly's core ships without messages — every string lookup calls Msg
// .replace, so the locale must load or inject crashes with a bare TypeError.
import * as BlockEn from 'blockly/msg/en';
import { blocksToCpp, STARTER_PROGRAM } from './codegen';
import type { WorkspaceJson } from './codegen';
import { useSim } from './simstore';
import { roleOf } from './solver';
import { listComps } from './model';
import type { Design } from './model';
import SerialMonitor from './SerialMonitor';
import { TOOLBOX, UNO_BLOCKS } from './blocks';

let defsReady = false;
function ensureBlockDefs() {
  if (defsReady) return;
  Blockly.setLocale(BlockEn as unknown as { [key: string]: string });
  Blockly.defineBlocksWithJsonArray(UNO_BLOCKS);
  defsReady = true;
}

export default function CodeStage({
  design, readOnly, onChange, onLog,
}: {
  design: Design;
  readOnly: boolean;
  onChange: (next: Design) => void;
  onLog?: (msg: string) => void;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const wsRef = useRef<Blockly.WorkspaceSvg | null>(null);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [json, setJson] = useState<WorkspaceJson | null>(() =>
    (design.meta?.blocks as WorkspaceJson | undefined) ?? STARTER_PROGRAM);
  const [compiling, setCompiling] = useState(false);
  const [compileErr, setCompileErr] = useState<string | null>(null);
  const [flashBytes, setFlashBytes] = useState<number | null>(null);
  const programHex = useSim((s) => s.programHex);
  const hasMcu = useMemo(() => listComps(design).some((c) => roleOf(c) === 'mcu'), [design]);

  const gen = useMemo(() => blocksToCpp(json), [json]);

  /* Mount Blockly once; the CODE view is display+edit of its own document —
     the canvas stages stay mounted elsewhere. */
  useEffect(() => {
    ensureBlockDefs();
    const host = hostRef.current;
    if (!host || wsRef.current) return;
    const ws = Blockly.inject(host, {
      media: '/app/blockly-media/',   // vite base /app/ (server/studio.js mounts dist there)
      toolbox: TOOLBOX,
      renderer: 'geras',
      grid: { spacing: 22, length: 3, colour: '#3a332e', snap: true },
      zoom: { controls: true, wheel: true },
      move: { drag: true, scrollbars: true },
      sounds: false,
      disable: !!readOnly,
    });
    wsRef.current = ws;
    // Load the saved program (or the starter on a fresh board).
    const saved = (design.meta?.blocks as WorkspaceJson | undefined) ?? STARTER_PROGRAM;
    try {
      Blockly.serialization.workspaces.load(saved as never, ws);
    } catch {
      Blockly.serialization.workspaces.load(STARTER_PROGRAM as never, ws);
    }
    const onWsChange = () => {
      const next = Blockly.serialization.workspaces.save(ws) as unknown as WorkspaceJson;
      setJson(next);
      if (saveTimer.current) clearTimeout(saveTimer.current);
      saveTimer.current = setTimeout(() => {
        if (readOnly) return;
        const d = designRef.current;
        if (d.meta?.blocks !== next) onChange({ ...d, meta: { ...(d.meta || {}), blocks: next } });
      }, 600);
    };
    ws.addChangeListener(onWsChange);
    return () => {
      ws.removeChangeListener(onWsChange);
      ws.dispose();
      wsRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Always-current design for the debounced save (the effect runs once).
  const designRef = useRef(design);
  useEffect(() => { designRef.current = design; }, [design]);

  const compile = useCallback(async () => {
    if (!gen.ok) { setCompileErr(gen.error || 'The program cannot generate code yet.'); return; }
    setCompiling(true);
    setCompileErr(null);
    try {
      const r = await fetch('/api/studio/compile', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ source: gen.cpp }),
      });
      const j = await r.json().catch(() => ({})) as { ok?: boolean; hex?: string; stderr?: string; flashBytes?: number; fitsTarget?: boolean };
      if (!r.ok || !j.ok || !j.hex) {
        setCompileErr((j.stderr || `compile failed (${r.status})`).slice(0, 4000));
        useSim.getState().setProgram(null, (j.stderr || 'compile failed').slice(0, 500));
        return;
      }
      setFlashBytes(typeof j.flashBytes === 'number' ? j.flashBytes : null);
      useSim.getState().setProgram(j.hex);
      onLog?.('program compiled — the MCU will run it while the simulation runs');
    } catch (e) {
      setCompileErr(String(e && (e as Error).message ? (e as Error).message : e));
      useSim.getState().setProgram(null, String(e));
    } finally {
      setCompiling(false);
    }
  }, [gen, onLog]);

  return (
    <div className="code-stage" role="region" aria-label="Code">
      <div className="code-blocks" ref={hostRef} aria-label="Blocks workspace" />
      <aside className="code-rail">
        <div className="code-rail-head">
          <h2 className="code-rail-title">Generated Arduino sketch</h2>
          <span className="code-live-hint">updates live as you drag blocks</span>
        </div>
        {!gen.ok && <p className="code-error" role="alert">{gen.error}</p>}
        <pre className="code-cpp mono" aria-label="Generated sketch">{gen.ok ? gen.cpp : '// (fix the blocks to generate code)'}</pre>
        <div className="code-actions">
          <button type="button" className="btn btn-primary btn-sm code-compile"
            disabled={compiling || !gen.ok || !!readOnly}
            title={readOnly ? 'Read-only view' : 'Compile with the server-side avr-gcc (Uno target)'}
            onClick={compile}>
            {compiling ? 'Compiling…' : 'Compile program'}
          </button>
          {programHex && flashBytes !== null && (
            <span className="chip c-chip-sm chip-ok code-flash-chip" title="The compiled sketch">
              ✓ {flashBytes.toLocaleString('en-US')} B flash · fits the Uno
            </span>
          )}
          {programHex && !hasMcu && (
            <span className="chip c-chip-sm code-hint" title="The program needs a target">
              Add an Arduino Uno to the board to run this program
            </span>
          )}
        </div>
        {compileErr && (
          <pre className="code-stderr mono" role="alert" aria-label="Compiler diagnostics">{compileErr}</pre>
        )}
        <SerialMonitor readOnly={readOnly} />
        <p className="code-note">
          Run starts the microcontroller: output pins become 5 V / 0 V sources on the board —
          wire an LED to <span className="mono">D13</span> and watch it blink.
        </p>
      </aside>
    </div>
  );
}
