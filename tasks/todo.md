# Task List: Hardware Lab Module (Phase 1)

## Phase 1: Foundation

- [x] Task 1: Write SQL migration script
  - **Acceptance:** 7 tables created, RLS enabled, indexes added, seed data inserted
  - **Verify:** Run in Supabase dashboard, check tables exist
  - **Files:** `server/hardware-schema.sql`
  - **Depends:** None

- [x] Task 2: Create server/hardware.js — projects CRUD
  - **Acceptance:** GET/POST/PATCH/DELETE /api/hardware/projects work
  - **Verify:** curl each endpoint, assert {ok,…} responses
  - **Files:** `server/hardware.js`
  - **Depends:** Task 1

- [x] Task 3: Create server/hardware-ai.js — AI service stub
  - **Acceptance:** Returns structured proposal from template
  - **Verify:** Call propose endpoint, assert schema shape
  - **Files:** `server/hardware-ai.js`
  - **Depends:** Task 1

> **Status of Phases 2–4 (2026-11-27):** superseded, not pending. The API tasks
> (4–7) shipped in `server/hardware.js` / `server/hardware-ai.js`; the frontend
> tasks (8–13) were written against `hardware-lab.html`, which was retired into
> ZapLabs Studio after parity sign-off (P8g) — the Studio (`studio/app`) is
> where that work lives now. The boxes below are kept as the original plan.

## Phase 2: Core API

- [ ] Task 4: Components endpoint
  - **Acceptance:** GET /api/hardware/components returns catalog; POST adds to project
  - **Verify:** curl endpoints, assert correct shapes
  - **Files:** `server/hardware.js`
  - **Depends:** Task 2

- [ ] Task 5: Nets endpoint
  - **Acceptance:** POST /api/hardware/projects/:id/nets creates connection; DELETE removes
  - **Verify:** curl endpoints, assert correct shapes
  - **Files:** `server/hardware.js`
  - **Depends:** Task 2

- [ ] Task 6: Validation endpoint
  - **Acceptance:** GET /api/hardware/projects/:id/validation returns structured results
  - **Verify:** curl endpoint, assert validation array
  - **Files:** `server/hardware.js`
  - **Depends:** Task 2

- [ ] Task 7: AI propose/apply endpoints
  - **Acceptance:** POST /ai/propose returns proposal; POST /ai/apply applies changes
  - **Verify:** curl endpoints, assert correct shapes
  - **Files:** `server/hardware.js`, `server/hardware-ai.js`
  - **Depends:** Task 3

## Phase 3: Frontend Redesign

- [ ] Task 8: Redesign hardware-lab.html — layout, typography, spacing
  - **Acceptance:** Professional engineering-tool aesthetic, proper type scale, 8px grid
  - **Verify:** Visual inspection, no console errors
  - **Files:** `hardware-lab.html`
  - **Depends:** None (can parallelize with Phase 2)

- [ ] Task 9: Wire frontend to real API — projects list, create, load
  - **Acceptance:** Dashboard loads projects from API; create saves to API; reopen loads
  - **Verify:** Playwright — create project, save, reopen, assert data persists
  - **Files:** `hardware-lab.html`
  - **Depends:** Task 2, Task 8

- [ ] Task 10: Schematic editor wired to API
  - **Acceptance:** Components render on canvas; save persists to API
  - **Verify:** Playwright — add component, save, reopen, assert component exists
  - **Files:** `hardware-lab.html`
  - **Depends:** Task 9

- [ ] Task 11: Component catalog + properties panel
  - **Acceptance:** Catalog sidebar shows components; properties panel shows selection
  - **Verify:** Playwright — click component, assert properties panel updates
  - **Files:** `hardware-lab.html`
  - **Depends:** Task 10

- [ ] Task 12: AI proposal UI (review/apply)
  - **Acceptance:** AI tab shows proposal; apply button saves changes
  - **Verify:** Playwright — open AI tab, assert proposal renders, click apply
  - **Files:** `hardware-lab.html`
  - **Depends:** Task 7, Task 11

## Phase 4: Integration + Polish

- [ ] Task 13: Browser verification (Playwright)
  - **Acceptance:** Full flow works — create, place components, save, reopen
  - **Verify:** Playwright script, no console errors
  - **Files:** None (verification only)
  - **Depends:** Task 12

- [ ] Task 14: Commit
  - **Acceptance:** All changes committed with descriptive message
  - **Verify:** git log shows commit
  - **Files:** All
  - **Depends:** Task 13

## §5.4 control cards — DONE 2026-10-10 (P14c)

**Status:** PASSED its harness `scripts/studio-p14c-controls-verify.js` (15/15) in a real browser; npm test 424/424.

- [x] Solver: `potentiometer` role + `potPins()`/`potTotalOhms()`/`potPosition()` — the wiper splits the track into two real resistors (CCW/Wiper/CW from pin labels or deterministic net order). Stamped in BOTH the DC and transient solvers.
- [x] Live controls: the run owns a transient `controls` map (`${partId}|wiper`) — `SolveOpts.controls` / `TransientOpts.controls` shadow the saved value, so dragging never edits the design.
- [x] Store: `controls` + `setControl` (NaN-refused, clamped 0..1); cleared on `start`/`stop`/`reset`.
- [x] UI: `ControlCards.tsx` — the Live controls tray at the bottom of the canvas; one card per controllable part while Running; slider + % value + kΩ readback + the wiper's solved volts; Stop clears the tray.
- [x] Library: Potentiometer added to the quick-add strip (10k/1k/100k/50k).
- **Regression caught:** the p13 pot now solves, so `analogRead(A0)` reads 511 (mid-rail) instead of 0 — the pot was previously an unsupported blocker that killed the whole solve.

## §4.3 SPICE mode — DONE 2026-10-12 (P16)

**Status:** PASSED its harness `scripts/studio-p16-ac-verify.js` (23/23) in a real browser; npm test 446/446.

- [x] `solveAc()` — phasor MNA (`canvas/solver.ts`): one complex solve per frequency. R = 1/R, C = jωC, L = 1/(jωL); junctions linearised about the DC bias (gd at the operating point); switches/pots stamp their DC conductances; parts with no model stay open and are named in the warnings (never a veto, same contract as the DC and transient solvers).
- [x] `cElim()` — complex Gaussian elimination with partial pivoting, mirroring the real solver; null on a singular system so the caller reports honestly.
- [x] Complex algebra: `cAdd`/`cSub`/`cMul`/`cInv`/`cAbs`/`cPhase` — phase in degrees, both it and the gain always reported together.
- [x] Sweep: log-spaced decades, the source's own frequency joins the grid only when it lands inside the range; capped at 400 points.
- [x] UI: `SimDialog.tsx` — the AC analysis is a real **Run AC sweep** (the "ships later" chip is gone), probe-net + AC-source pickers, start/stop/points-per-decade fields, and a Bode table (frequency · gain dB · phase · |V(probe)|).
- [x] Formatting: `fmtFreq` (engineering Hz) + `gainDb` (clipped ±300 dB so a division by ~0 never prints ∞) — kept in `solver.ts` so dialog and tests agree.
- **The reference circuit:** an RC low-pass (1k/1µF, fc = 159.15 Hz) reads −2.99 dB and −44.9° at 158.5 Hz, |V(probe)| = 0.7086 V at the corner — the sweep matches the analytic Bode, and the low band is flat within 0.02 dB.
- **The honest lines:** a DC-only supply is refused naming the source and what to set ("sine 2.5 60"); no probe picked, a probe on a net with no AC model, an unwired source and inverted frequency ranges are all refused with a reason; a clean board fabricates zero warnings.

## §7 schematic realism — DONE 2026-11-27 (P15)

**Status:** PASSED `scripts/studio-p15-realism-agentloop-verify.js` (64/64, parts 1–2) in a real browser; npm test 470 (467 pass, 3 skipped — the vendored avr-gcc is absent here).

The feature had shipped in `studio/app/dist` but its source was never committed (`tsc` failed on `paused`/`pinLevels`; a rebuild would have dropped it). Recovered from the shipped bundle and verified by rebuilding and diffing against it, then finished:

- [x] `schematic.mjs` (shared with the public viewer): IEEE zigzag resistor; pin metadata `id` (short label) / `pos` (label side) / `pol` (polarity tick); `symbolFor` falls back to the part's NAME when the type says nothing (a `generic` part named "5V", "GND", "Potentiometer" draws as what it is); `netColour()` + `NET_COLOURS`.
- [x] `CanvasStage.tsx`: pin names, polarity ticks, the pin-1 square, rail-coloured nets and junctions, the MCU's live pin levels (`c-pin-hi` / `c-pin-lo`) while a program runs, and a run/pause banner instead of the "resize to edit" text.
- [x] `CodeStage.tsx` (§4.5, same loss): the serial / analog-read / PWM blocks and the Serial monitor mount. Block definitions now live in `canvas/blocks.ts` (plain data) so `tests/blocks.test.mts` holds the toolbox against the codegen.
- [x] `BreadStage.tsx` / `breadart.ts`: the substrate box (`boardX/Y/W/H`) and fit-to-view that waits for a laid-out stage and re-fits only when the board changes size.
- [x] `vite.config.ts`: the build copies Blockly's media from `node_modules/blockly/media` — it used to come from an untracked `public/` directory, so a clean build shipped the Code view without its sprites.
- **Three things the shipped bundle got wrong, fixed here:** rail colours never applied (set as `stroke=`/`fill=` attributes, which lose to the `.c-net` class rule and cannot carry `var()` — now inline style, with `--net-*` tokens for day and night); the breadboard's column numbers straddled the board's top edge; `.c-part { cursor: move }` applied under every tool (kept the source's `.stage.tool-select .c-part`).

## The AI loop — DONE 2026-11-27 (P17)

**Status:** PASSED `scripts/studio-p15-realism-agentloop-verify.js` part 3 in a real browser, and `studio/app/tests/agentloop.test.mts` (the scripted agent + the server's check rules + the client merge and verification, driven to convergence with no browser).

Propose → verify → apply → fix → verify. The agent is still the scripted engine (locked decision: no live LLM); what closed is the loop around it.

- [x] `agentverify.ts`: every edit proposal is verified BEFORE Apply — the design checks (dry run on the board as it is and as proposed) and a DC solve of both — and reported as resolved / new / still open, with the solver's per-LED readout and the assumptions the scenario made (named rails as sources, the controller pin that feeds an LED driven HIGH).
- [x] `AgentDock.tsx`: the verification card sits above Apply and stays with the applied change; what is still open and has a remedy is offered as the next fix (errors first, one per remedy), which runs the same loop.
- [x] `POST /api/studio/projects/:id/checks/preview`: the check rules on a supplied design, stored nowhere.
- [x] `hardware-ai.js` remedies are real: the series-resistor fix inserts IN SERIES (new `disconnections` in the proposal; the merge engine lifts the pin first) using the value the solver worked out; the ground/power fix joins only free supply pins; `Fix: …` prompts can no longer be hijacked by the wire intent; "Add an LED" wires the cathode to ground when a ground net exists.
- [x] Check rule fix: an LED sharing the GND rail with the controller's GND pin was reported as "no series resistor" — the rule now reads controller SIGNAL pins on non-rail nets only (it sent the loop round for a second, wrong resistor).
- **The reference run:** an ESP32 driving an LED straight from GPIO4 → ground fix (solver then reports "would burn, needs ≥ 68 Ω") → 68 Ω in series (solver: 19 mA) → power-rail fix → clean. Three approvals, one resistor, no pin on two nets.
- **Offline harness:** `scripts/studio-offline-harness.js` runs the built app in Chromium with no server, database or credentials (a stand-in API over the real agent and check rules; the MCU runs a hand-assembled "D13 HIGH" image, so no avr-gcc either). `npm run studio:build && node scripts/studio-p15-realism-agentloop-verify.js`.

## P13: Physical telemetry bridge (live hardware) — software DONE 2026-11-27, hardware not yet tried

**Status:** started on the user's call (2026-11-27), software parts only, against a mock probe. PASSED `scripts/studio-p13-probe-bridge-verify.js` (67/67) and `scripts/studio-p13-characterise-verify.js` (94/94) in a real browser, offline; npm test 590 (586 pass, 4 skipped — the vendored avr-gcc is absent here). With an AVR toolchain present the 4 run and pass: the sketch compiles (avr-gcc 9.5, 4,112 B flash, no warnings) and, on a simulated ATmega328P, streams what is on its pins.

**No physical board has been connected.** Everything below is verified against the simulated chip, a stand-in serial port and a pseudo-terminal.

- [ ] Task P13-1: Pick the probe MCU + rig (supply chain) — the reference firmware targets the Uno/Nano (ATmega328P), the chip the Studio can already simulate. The rig is still open.
- [x] Task P13-2: Firmware — `studio/probe/zap_probe/` (`zap_probe.ino` + `zap_frame.h`): A0–A5 and D2–D13 at 100 frames/s over USB serial, 115200 baud; measures its own supply against the bandgap and reports it as the ADC reference.
- [x] Task P13-3: Transports — `canvas/probelink.ts`: WebSerial (Chromium), a WebSocket relay for other browsers (`studio/probe/relay.js`, no dependencies, loopback only, origin-checked), and a simulated probe.
- [x] Task P13-4: Receiver — the **Probe** tab in the panels dock (`canvas/ProbePanel.tsx`). The connection belongs to the workspace, so it survives tab switches; the lead-to-net map is browser-local per project and nothing touches the saved design (the run-scoped accessory the plan asked for).
- [x] Task P13-5: Compare mode — `compareProbe()` in `canvas/probe.ts`: each lead's reading beside the solver's voltage for its net while the simulation runs; a divergence says what the reading suggests; a net the design drives outside 0–5 V is refused before anything is connected.
- [x] Task P13-6: Mock-probe harness — `scripts/studio-p13-probe-bridge-verify.js` (simulated probe, a stand-in `navigator.serial` playing the firmware's byte stream, the real relay, the unsafe-net warning) plus `tests/probe.test.mts`, `probelink.test.mts`, `probe-firmware.test.mts` and `studio/probe/relay.test.js`.
- [x] Task P13-7: Recording → component-characterization dataset — `canvas/characterise.ts` and the **Measure parts** section of the Probe tab. A recording yields an LED's or diode's V-I points and forward voltage (through its series resistor), a resistor pair's ratio against tolerance, and a capacitor's value from the time constant of its RC edges; each result states its uncertainty and what it assumes, and a part that cannot be read says which net needs an analog lead. **Use … in the simulation** stores the measurement in the part's `simModel` (`measured 3.01V`), which all three solvers now honour and name in their warnings; `value` and the BOM are untouched. **Download dataset** writes `zaplabs-characterisation/1` JSON. Tests: `tests/characterise.test.mts` (the "board" is the solver run on an as-built design; measuring it recovers the as-built parts) and the harness above.
- [x] Task P13-8: More readings — a potentiometer's wiper position (it can set the simulation's wiper to match) and an inductor's winding resistance, in `canvas/characterise.ts`. Inductance and ESR are not measured: both need edges far faster than 100 frames/s, so they wait for a fast-capture mode in the firmware.
- [x] Task P13-9: Part library — `canvas/partlib.ts` and the **Part library** section of the Probe tab and of Settings. **Save to part library** keeps a measurement in this browser (`zs-part-library`), keyed by the part's kind and value; on another board the same part is offered its measured model, and the library exports and imports as JSON. It is browser-local: nothing is stored on the server and the scripted agent does not read it.
- [x] Task P13-10: Bench kit for the first real board — `studio/probe/selftest.js` (`node studio/probe/selftest.js <port>`: reads the stream with no browser and says whether the header, the checksums, the frame rate and the reference voltage are what the firmware promises) and `studio/probe/BENCH.md` (the procedure: what to wire, what to compare against a multimeter, what to write down). Tested against a pseudo-terminal only.

**The protocol (ZP1):** one ASCII line per message, NMEA-style checksum — `$ZPH,1,<firmware>,<vref mV>,<frames/s>,<adc bits>*CS` and `$ZPF,<seq>,<ms>,<a0>…<a5>,<digital mask hex>*CS`. Text rather than binary so any serial monitor reads it and a damaged byte costs one line.

**Open before it is a product** (see `studio/probe/README.md`):
- A real Uno/Nano on a real board: ADC accuracy, the bandgap calibration, USB latency, the WebSerial permission flow.
- The relay in Firefox and Safari. Chromium asks the user before a page may reach loopback; the other two are untested.
- The studio host's CSP allows `ws://127.0.0.1:8787` from Express (`server/index.js`). `deploy/Caddyfile` sets its own CSP and was left alone: a proxy in front of the studio host must allow the same source or the relay is blocked there.
- A reading is a half-second average at 100 frames/s: it is a multimeter, not an oscilloscope.
- Measure parts has only ever read boards the solver made up. Open on real hardware: how good the forward-voltage figure is with an uncalibrated reference, and whether real edges are clean enough for the time-constant fit.
- Measure parts does not cover inductance, ESR, or a part on a node shared with a third conducting part. The part library lives in one browser and the scripted agent does not read it.
- `studio/probe/BENCH.md` has not been followed by anyone: no probe board was available when it was written.

## P18: Fabrication export — DONE 2026-11-27, no board fabricated yet

**Status:** PASSED `scripts/studio-p18-fab-export-verify.js` (56/56, real browser, offline) and `scripts/studio-p18-fab-verify.mjs` (123/123 by independent readers, 6/6 on the Studio side). Tests: `tests/pcb.test.mts`, `pcbroute.test.mts`, `fabfiles.test.mts`, `exporters.test.mts`. How it works, what was checked and by what, and every limit: `studio/FABRICATION.md`.

**No board has been made from these files and no fabricator's checker has read them.**

- [x] One board model — `canvas/pcb.ts` with real land patterns in `canvas/footprints.ts` (0402–1206 chip resistors, capacitors, inductors, LEDs and diodes; axial and radial through-hole parts; 3 and 5 mm LEDs; a tactile switch; two potentiometers; a supply header). The PCB tab, the 3D tab and every export read this one model.
- [x] Two-layer autorouter — `canvas/pcbroute.ts`, deterministic, run in the layout worker (`canvas/fabwork.ts`), and a separate copper check — `canvas/pcbcheck.ts` — that measures the routed shapes with no knowledge of the router's grid: clearance between nets, distance to the edge and the mounting holes, drill-to-drill, and that every routed connection really joins its pads.
- [x] The PCB tab draws the routed copper on both layers; a connection the router could not make stays dashed and is counted. Parts drag and turn (double-click).
- [x] Export → Fabrication: Gerber RS-274X + Excellon drill in a zip, pick and place CSV, STL, STEP. The Gerbers are refused, with the reason, while a connection is unrouted or the copper check fails; the other files still download.
- [x] Read back by tools that are not the Studio: `unzip`, gerbonara, pygerber, shapely (the netlist extracted from the copper alone matches the design: no shorts, no opens), trimesh, numpy-stl, OpenCASCADE.
- [ ] IPC-2581 — listed and disabled. Nothing was built: it ships only once a file validates against the consortium's schema.

**Open before it is a product:**
- Order a board. Run a fabricator's own checker on a package first.
- A module, a sensor, an IC or an unknown package gets a generic 1×N pin header, named in the checklist: the real part will not drop into it. The land-pattern list needs to grow: DIP, SOIC, SOT-23 and TO-220 first.
- No rip-up and retry, no copper pours, no manual track editing, two layers only. In a 3,000-board random run about 6% of connections were left unrouted; they are reported and block the Gerbers.
- Above roughly 75,000 mm² the routing grid coarsens to 0.5 mm and small chip pads may be unreachable.
- The outline is a rectangle with four mounting holes; every part is on the top side.
- `scripts/studio-p7-verify.js`, `-p8f-perf-` and `-p9a-history-export-` were updated for the routed view but not run: they need the live studio server.
