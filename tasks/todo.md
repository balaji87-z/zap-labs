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

**Status:** started on the user's call (2026-11-27), software parts only, against a mock probe. PASSED `scripts/studio-p13-probe-bridge-verify.js` (73/73) and `scripts/studio-p13-characterise-verify.js` (145/145) in a real browser, offline; npm test 694 (685 pass, 9 skipped — the vendored avr-gcc is absent here). With an AVR toolchain present the 9 run and pass: the sketch compiles (avr-gcc 9.5, 6,684 B flash, 1,476 B RAM) and, on a simulated ATmega328P, streams what is on its pins and answers a fast capture.

**No physical board has been connected.** Everything below is verified against the simulated chip, a stand-in serial port and a pseudo-terminal.

- [ ] Task P13-1: Pick the probe MCU + rig (supply chain) — the reference firmware targets the Uno/Nano (ATmega328P), the chip the Studio can already simulate. The rig is still open.
- [x] Task P13-2: Firmware — `studio/probe/zap_probe/` (`zap_probe.ino` + `zap_frame.h`): A0–A5 and D2–D13 at 100 frames/s over USB serial, 115200 baud; measures its own supply against the bandgap and reports it as the ADC reference.
- [x] Task P13-3: Transports — `canvas/probelink.ts`: WebSerial (Chromium), a WebSocket relay for other browsers (`studio/probe/relay.js`, no dependencies, loopback only, origin-checked), and a simulated probe.
- [x] Task P13-4: Receiver — the **Probe** tab in the panels dock (`canvas/ProbePanel.tsx`). The connection belongs to the workspace, so it survives tab switches; the lead-to-net map is browser-local per project and nothing touches the saved design (the run-scoped accessory the plan asked for).
- [x] Task P13-5: Compare mode — `compareProbe()` in `canvas/probe.ts`: each lead's reading beside the solver's voltage for its net while the simulation runs; a divergence says what the reading suggests; a net the design drives outside 0–5 V is refused before anything is connected.
- [x] Task P13-6: Mock-probe harness — `scripts/studio-p13-probe-bridge-verify.js` (simulated probe, a stand-in `navigator.serial` playing the firmware's byte stream, the real relay, the unsafe-net warning) plus `tests/probe.test.mts`, `probelink.test.mts`, `probe-firmware.test.mts` and `studio/probe/relay.test.js`.
- [x] Task P13-7: Recording → component-characterization dataset — `canvas/characterise.ts` and the **Measure parts** section of the Probe tab. A recording yields an LED's or diode's V-I points and forward voltage (through its series resistor), a resistor pair's ratio against tolerance, and a capacitor's value from the time constant of its RC edges; each result states its uncertainty and what it assumes, and a part that cannot be read says which net needs an analog lead. **Use … in the simulation** stores the measurement in the part's `simModel` (`measured 3.01V`), which all three solvers now honour and name in their warnings; `value` and the BOM are untouched. **Download dataset** writes `zaplabs-characterisation/1` JSON. Tests: `tests/characterise.test.mts` (the "board" is the solver run on an as-built design; measuring it recovers the as-built parts) and the harness above.
- [x] Task P13-8: More readings — a potentiometer's wiper position (it can set the simulation's wiper to match) and an inductor's winding resistance, in `canvas/characterise.ts`. Inductance and ESR need edges far faster than 100 frames/s: see P13-11.
- [x] Task P13-9: Part library — `canvas/partlib.ts` and the **Part library** section of the Probe tab and of Settings. **Save to part library** keeps a measurement in this browser (`zs-part-library`), keyed by the part's kind and value; on another board the same part is offered its measured model, and the library exports and imports as JSON. It is browser-local: nothing is stored on the server and the scripted agent does not read it.
- [x] Task P13-10: Bench kit for the first real board — `studio/probe/selftest.js` (`node studio/probe/selftest.js <port>`: reads the stream with no browser and says whether the header, the checksums, the frame rate and the reference voltage are what the firmware promises) and `studio/probe/BENCH.md` (the procedure: what to wire, what to compare against a multimeter, what to write down). Tested against a pseudo-terminal only.
- [x] Task P13-11: Fast capture — firmware `zap-probe/1.1` captures 512 samples of one analog channel at 71,428 samples/s (ADC prescaler 16, the datasheet's 1 MHz maximum; 10 bits, about 4.5 counts absolute against 2 at the normal clock), optionally driving one of its own pins to make the edge. The link is now two-way: the Studio asks with a checksummed `$ZPC` line over WebSerial or the relay (which forwards only valid probe commands), and firmware 1.0 is recognised and told to reflash. From a capture `canvas/characterise.ts` reads a capacitor's ESR and value and an inductor's inductance, each with its uncertainty. Through 220 Ω: ESR from about 0.5–0.7 Ω (smaller is reported as "under X", never a number), capacitance 0.7–900 µF, inductance 14 mH–0.56 H. Refused with the reason: a series resistor under 175 Ω (the pin's 25 mA limit), an inductor on the ground side of its resistor, a drive net on a rail or shared with another load. Inductance and capacitance are offered to the simulation; ESR is not modelled by the solvers and goes to the dataset and the library only. The simulated chip does not model ADC timing, so the firmware tests use a datasheet-timed stand-in.
- [x] Task P13-12: The relay in the browsers it exists for (2026-11-28) — `scripts/studio-p13-relay-browsers-verify.js` runs the built app in each of Playwright's engines against the real relay, from an http page and from an https page served by a real local server with the studio host's Content-Security-Policy (`open({ browser, serve })` in `scripts/studio-offline-harness.js`; a browser that is not installed or will not start is reported as not run). Found: Chromium and Firefox connect from both pages; from a public address, as the hosted Studio is, both ask the user first; WebKit connects from the http page and refuses an https page outright as insecure content, `localhost` as well as `127.0.0.1`. The Probe tab now tells these apart (`relayRefusalText` in `canvas/probelink.ts`): no relay, an https page in WebKit, the site's policy, a permission set to block, and a browser waiting on its prompt (a note after four seconds, and Cancel). Before, the policy and the WebKit refusals left it on “Connecting…”: the browser reports an error and never a close. `deploy/Caddyfile` replaced the platform's policy with one that had no relay in it (measured with Caddy 2.11.9); it now adds the one source for the studio host only, and `studio/probe/csp.test.js` keeps the page, the relay, the platform and the Caddyfile in agreement. The table, the versions, and what ran each cell: `studio/probe/README.md`, “Which browsers reach the relay”. npm test 701 (692 pass, 9 skipped); `npm run studio:e2e` 32 harnesses, 986 checks, Chromium only on the machine it was run on.

**The protocol (ZP1):** one ASCII line per message, NMEA-style checksum — `$ZPH,1,<firmware>,<vref mV>,<frames/s>,<adc bits>*CS` and `$ZPF,<seq>,<ms>,<a0>…<a5>,<digital mask hex>*CS`. Text rather than binary so any serial monitor reads it and a damaged byte costs one line.

**Open before it is a product** (see `studio/probe/README.md`):
- A real Uno/Nano on a real board: ADC accuracy, the bandgap calibration, USB latency, the WebSerial permission flow.
- The relay in Safari itself. What is known (P13-12): Playwright's WebKit 26.5 and 27.2 on Linux refuse `ws://127.0.0.1:8787` from an https page and accept it from an http page, so from the hosted Studio a WebKit browser cannot use the relay as built (it would need `wss://` and a certificate the browser trusts). Safari.app was not driven (`safaridriver` needs a setting switched on), and the Probe tab's own wording was never seen in a WebKit browser, only against a stand-in socket. The four manual steps are in `studio/probe/README.md`.
- The relay in Firefox on a desktop. What is known: Playwright's Firefox 153 and 159 and Mozilla's release 161, all on Linux, connect from an http and an https page; from a public address the release build holds the connection behind a prompt, connects when the permission is set to allow and refuses when it is set to block. Not known: what the prompt looks like to a person, and what Firefox does when it goes unanswered (one run ended by itself and could not be repeated). Firefox and WebKit could not be started on the Mac this was built on (no desktop session), so `npm run studio:e2e` reports both as not run there, as it does on CI.
- The hosted Studio has never been loaded for any of this: the pages were local, with the address marked public by a browser flag. With the Cloudflare tunnel (`start.sh`) the platform's own policy is the only one and allows the relay for the studio host. With the Caddy front the fix in `deploy/Caddyfile` takes effect only when the front is redeployed, and `ZAPLABS_DOMAIN` must list the studio host; neither the production proxy nor the Compose file was run. Seen while measuring and left alone: behind Caddy the whole site gets Caddy's policy, which lacks the Cloudflare sources the platform's own policy lists (`challenges.cloudflare.com`, `static.cloudflareinsights.com`, `https://unpkg.com` under `connect-src`).
- A reading is a half-second average at 100 frames/s: it is a multimeter, not an oscilloscope.
- Measure parts has only ever read boards the solver made up. Open on real hardware: how good the forward-voltage figure is with an uncalibrated reference, and whether real edges are clean enough for the time-constant fit.
- Fast capture has never met silicon: the real sample spacing, the assumed 2 µs edge-to-sample delay, converter noise at 1 MHz, the pin's assumed 25 ± 20 Ω, and real electrolytics and coils are all unmeasured. `studio/probe/selftest.js --loopback A2=D8` and `BENCH.md` measure them.
- Measure parts does not cover a part on a node shared with a third conducting part, an ESR under about 0.5 Ω, or an inductor under 12 mH. The part library lives in one browser and the scripted agent does not read it.
- `studio/probe/BENCH.md` has not been followed by anyone: no probe board was available when it was written.

## P18–P22: Fabrication export — DONE 2026-11-28, no board fabricated yet

**Status:** PASSED, with P23's, P24's, P25's, P26's and P27's boards (2026-11-28): `scripts/studio-p18-fab-export-verify.js` (357/357, real browser, offline), `scripts/studio-p18-fab-verify.mjs` (1,840/1,840 by independent readers, 80/80 on the Studio side), `scripts/studio-p19-footprints-verify.mjs` (5,747/5,747 against the published files; not run again for P27, which touches no footprint) and `scripts/studio-p22-ipc2581-verify.mjs` (2,370/2,370). Tests: `tests/pcb.test.mts`, `pcb-p23.test.mts`, `pcbroute.test.mts`, `pcbfollow.test.mts`, `pcbsides.test.mts`, `outline.test.mts`, `outlineedit.test.mts`, `pcboutline.test.mts`, `faboutline.test.mts`, `pcblayers.test.mts`, `fabfiles.test.mts`, `exporters.test.mts`, `ipc2581.test.mts`. How it works, what was checked and by what, and every limit: `studio/FABRICATION.md`.

**No board has been made from these files and no fabricator's own checker has read them.** The nearest thing: Diode's `pcbc` design-rule check, `standard` and `jlc` kits, passes all 40 exported fixture boards with no errors or warnings.

- [x] One board model — `canvas/pcb.ts` with real land patterns in `canvas/footprints.ts` (0402–1206 chip resistors, capacitors, inductors, LEDs and diodes; axial and radial through-hole parts; 3 and 5 mm LEDs; a tactile switch; two potentiometers; a supply header). The PCB tab, the 3D tab and every export read this one model.
- [x] Two-layer autorouter — `canvas/pcbroute.ts`, deterministic, run in the layout worker (`canvas/fabwork.ts`), and a separate copper check — `canvas/pcbcheck.ts` — that measures the routed shapes with no knowledge of the router's grid: clearance between nets, distance to the edge and the mounting holes, drill-to-drill, and that every routed connection really joins its pads.
- [x] The PCB tab draws the routed copper on both layers; a connection the router could not make stays dashed and is counted. Parts drag and turn (double-click).
- [x] Export → Fabrication: Gerber RS-274X + Excellon drill in a zip, pick and place CSV, STL, STEP. The Gerbers are refused, with the reason, while a connection is unrouted or the copper check fails; the other files still download.
- [x] Read back by tools that are not the Studio: `unzip`, gerbonara, pygerber, shapely (the netlist extracted from the copper alone matches the design: no shorts, no opens), trimesh, numpy-stl, OpenCASCADE.
- [x] P19 land patterns — DIP-4…28 (300 mil) and wide DIP-24…48, narrow SOIC-8/14/16, SOT-23/-5/-6, TO-220, TO-92; the Arduino Uno R3 shield headers, the Arduino Nano and Espressif's ESP32-DevKitC V4; DHT11/DHT22 and a 12 mm buzzer. Chosen by the Footprint field or the vendor's part number, never guessed from a name. IC pins map by number; board pins by the vendor's printed name; anything else keeps the generic header with the reason.
- [x] P20 router — each net keeps its own clearance, and bounded rip-up and retry: on the 3,000-board random run 3.86 % → 3.14 % of connections unrouted (nearly all of what is left is a pad lying on another net's pad), on 150 large packed boards 3.58 % → 0.50 %, SOT-23-5/-6 escapes 60 → 96 of 96. An optional ground pour on the bottom layer (`design.fab.pour`, off by default, thermal reliefs on through-hole ground pads) that the copper check measures and the Gerbers carry. Route by hand on the PCB tab (`design.fab.tracks` / `vias`): pad to pad with layer changes, lock a net, delete; the autorouter treats it as fixed and the same check judges it.
- [x] P23 fine-pitch packages and makers' boards (2026-11-28) — 111 files of the KiCad library as land patterns: TQFP and LQFP with 32 to 100 pins, QFN-16 to QFN-56 with an exposed pad, TSSOP, SSOP and MSOP, each compared pad by pad with its file, corner radius included. Pads are rounded where the library's are (square corners would put the corner pads of a QFN-32 0.177 mm apart instead of 0.229), in the check, the Gerbers and IPC-2581. A package is named by the library's file name; a shorter name is taken only when one file fits it (`LQFP48` yes; `TQFP-32` and `QFN-32` no, and the reason lists the sizes). The exposed pad is the pad after the last pin, wired by that number or as `EP`. The router lines its grid up with fine-pitch pads and lets a track leave a pad along its axis: package to header at the default 0.25 mm track, every pad out on 28 of 28 boards at 0.8 mm pitch, 136 of 136 at 0.65 mm, 220 of 228 at 0.5 mm (before: 8 of the 48 pads of an LQFP-48), and 0 of 52 at 0.4 mm, where the track does not fit between the pads; the checklist then says so and names a width that does (0.18 mm). Boards, by Footprint only: the 30-pin DOIT ESP32 DEVKIT V1 (`ESP32-DEVKIT-V1-30`; no maker's file exists, so two footprints drawn independently that agree hole for hole, and the printed names read from a photograph), Adafruit's BMP280 breakout and 1.3 inch SSD1306 OLED (Adafruit's own board files), EastRising's 0.91 inch OLED module. With P24: stored copper laid again to a moved fine-pitch pad is searched on the same grid and leaves the pad the same way, and a piece being drawn is measured to a pad's rounded corner.
- [x] P22 IPC-2581 revision C — offered, gated like the Gerbers. Every exported fixture validates against the schema, `pcbc` reads back the layers, parts, placements and BOM, and the Gerbers `pcbc` makes from the file match the board model under the same independent readers as the Studio's own. The board is stated as 1.6 mm, 2 layers, 1 oz copper; material, finish and tolerances are not stated.
- [x] P24 stored copper follows its part — each end of a hand-drawn or locked track names the pad it is on (`ends` in `design.fab.tracks`; old copper is read as attached where an end sits on a pad's centre). When the pad is elsewhere (part dragged or turned, footprint changed, auto-placed parts shifted) the connection moves whole if both ends are on that part, is otherwise laid again by the router's single-connection search on the layers it used, and is stretched and reported by the check when there is no legal path. The PCB tab stores the move and the re-shaped copper as one change, so one undo restores both, and its status line says what followed. While a track is drawn, a piece that would fail the check is marked and named before it is placed.

- [x] P25 parts on the bottom side — any part can be turned over (`design.pcb[id].side = "bottom"`; the Flip button or F on the PCB tab, one undo step with the copper that followed). The model keeps one frame, the board seen from above: a bottom part is its footprint mirrored left to right and then turned by `rot`, counter-clockwise seen from above, and one function (`padLayers`) tells the router, the check, the pour, stored copper and every exporter which copper layers a pad is on. Parts on opposite sides may share board except where a drilled pad of one lies in the other's courtyard. The Gerbers gain a bottom silkscreen (only when a part is below; its lettering mirrored in the file) and bottom copper and mask for bottom surface-mount pads; pick & place states the side and KiCad's position-file rotation; IPC-2581 writes a mirrored component on `B_Cu`; STL, STEP and the 3D tab hang the body below the board. The pour clears a bottom surface-mount pad of another net and joins a ground one by thermal spokes, except between the pins of a fine-pitch package, where no spoke fits and the pin keeps its track alone. Copper stored on a part that is turned over goes with it mirrored onto the opposite layer when both ends are on that part, and is laid again from the pad's new layer otherwise. Read back on seven two-sided boards, a QFN-32 on the bottom beside the pour among them: `pcbc` places every package pin, mirrored by its own reading of the file, on the pad the Studio drew, and its placement list agrees with the Studio's pick & place file row for row. A board with no bottom part exports the bytes it did before (SHA-256 of every file of 29 boards). Router regression unchanged (1,086 of 34,685 unrouted on 3,000 random boards, before and after); with 35 % of the parts below, 1,075.
- [x] P26 the user sets the board's outline and its holes — `design.fab.outline` is a rectangle of a set size, a circle or a simple polygon, each with one corner radius or none; `design.fab.holes` lists the mounting holes. No stored outline is the automatic rectangle with its four holes, and all 36 fixture boards that store none export the bytes they did. The model carries the true edge as one loop of lines and arcs (`canvas/outline.ts`, `board.shape`) beside its bounding box, which stays the frame of every export. The router keeps tracks, vias and its grid 0.5 mm inside the true edge, the pour is clipped to it, and the copper check measures every piece of copper against each line and arc with code of its own. A set outline does not grow with the parts: a part over its edge is named on the PCB tab and in the checklist and left where it is, copper outside the keep-in fails the check (which refuses the Gerbers and IPC-2581), a new part is placed on free board or beside the board and named, and an outline that cannot be a board (it crosses itself, a radius does not fit) is refused with the reason, never altered. The Gerber outline has true arcs (`G02`/`G03`, `G75`), the IPC-2581 profile the standard's curve steps, the STL flat sides no more than 0.01 mm inside an arc, the STEP file cylindrical faces. The PCB tab's Board mode chooses the shape, takes sizes as numbers, and moves corners, edges, the rim, polygon corners and holes by mouse or by N and the arrow keys, one undo step a change, each announced; Automatic removes what was set after saying so. Read back on five shaped boards with parts on both sides and a pour: the outline file is one closed loop of the model's area and box, all copper is inside it by the keep-out, the STEP and STL board is that area less the drilled holes times the thickness, and `pcbc` reads the curved profile and draws it as arcs. On the 3,000-board run the shapes cost no connection (1,086 of 34,685 unrouted on every edge with the same holes), at 1.4 to 2.3 times the routing time.
- [x] P27 a board can have four copper layers — `design.fab.layers = 4`; anything else is two, and all 42 two-layer fixture boards export the bytes they did. A layer is a number that never changes meaning: 0 top, 1 bottom, 2 the inner layer under the top, 3 the inner layer above the bottom, so the order from the top is 0, 2, 3, 1 and stored copper on layer 1 is still the bottom; one function (`copperLayer`) gives a layer its place, its name on screen and its name in each file. Vias and through-hole pads go through all four layers; there are no blind or buried vias. The stack-up is a stated nominal, JLCPCB's published `JLC04161H-7628` (0.035 / prepreg 0.2104 / 0.0152 / core / 0.0152 / 0.2104 / 0.035 mm, 1 oz outside and 0.5 oz inside), with the core written 1.0788 mm instead of the published 1.065 so that the sheets add up to 1.6 mm; the README, the Export dialog and the IPC-2581 stack-up carry it and say it is the fabricator's to confirm. The router routes the two outer layers first, exactly as the two-layer board, and opens the inner layers only for what is left, so four layers never leave more unrouted than two: on the 3,000-board random run 1,086 → 1,084 of 34,685 (1,083 are a pad on another net's pad), on 150 large packed boards 71 → 12 of 12,931 (0.55 % → 0.09 %), a 100-pin QFP to a header 97 → 99 of 100 pads, 0.4 mm pitch still 0 of 2,512 at the default track. The ground pour goes on the inner layer under the top unless other layers are chosen (any of inner 1, inner 2, bottom), and a supply net can have a plane on an inner layer (`design.fab.plane`); on a four-layer board a plane makes the connections it reaches (a pad's own hole, a via), the poured nets being routed after the pour, and what counts as connected is the copper check's reading of the finished copper (`padPieces`), which the Python readers' netlist from the Gerbers and a bitmap of the copper in the unit tests both agree with; where routing the poured nets last would leave more open, the plain routing is kept. The check measures every layer and names a fault by its layer. The Gerbers gain `In1_Cu.g2` and `In2_Cu.g3` with the bottom numbered L4; IPC-2581 has four conductor layers, two prepregs and a core, and `pcbc` reads them back, writes its own four copper Gerbers and passes both design kits. On the PCB tab the Board control chooses two or four layers, the pour's layers and the plane's net; the legend's keys hide and show a layer; the inner layers have a dash pattern and a hatching each; routing by hand picks its layer by button, V, Shift+V or 1 to 4; going back to two layers asks first and keeps an inner track as reported stray copper that refuses the Gerbers until it is dealt with.

**Open before it is a product:**
- Order a board. Run a fabricator's own checker on a package first.
- A part with no sourced pattern still gets a generic 1×N pin header with the reason: an IC with named pins (no IC pinouts ship; `EP` is the one name read); the catalog's ESP32 Dev Board (sold as "DEVKIT V1" with 30 and with 36 pins, and the row says 38), BMP280 and OLED, which name a chip and not a board, until their Footprint names one of the boards there are; the unbranded 0.96 inch four-pin OLED, of which no maker's drawing was found; a fine-pitch name that fits several library files; QFN-64 and larger, DFN, BGA, gull-wing packages with an exposed pad, and the 28 library files left out by name (pads 0.15 mm apart, or not a plain ring of pads). The catalog Uno goes back to a generic header if its `VCC` pin is wired: that is not a name printed on the board.
- Fine pitch: there is no solder paste layer, so a stencil cannot be ordered from the files. At 0.4 mm pitch (the RP2040) the design has to set a track of 0.18 mm or less itself; the Studio does not narrow one. An exposed pad is reached only from a pin of the ring on its net or through a via beside it, otherwise by hand; the router puts no via in a pad and there are no thermal vias. Nets thrown at random across two or three fine-pitch packages leave about 7 % unrouted on two layers (60 boards). Two fine-pitch packages off each other's grid route worse than one. No fine-pitch part has been soldered to one of these patterns.
- Rip-up is bounded and can stop with connections open on a crowded board. On a two-layer board the pour never counts as making a connection; on four layers a plane does, where the copper check reads it off the finished copper. Two layers or four: no six, no blind or buried vias, no other thickness or copper weight, one supply plane at most and none on the top layer.
- Nobody has had a four-layer board made, and no fabricator has confirmed the stack-up: it is one fabricator's published nominal, read once, with the core adjusted by 0.0138 mm to add up to 1.6 mm. Nothing is computed from it (no impedance). That a plane makes a connection rests on the check, the Gerber netlist readers and a bitmap test agreeing; whether four 0.5 mm spokes carry a pin's current is not considered. A surface-mount pad on a poured net is joined by a track: the router drops no via beside it into the plane. A dense package is still short of room for vias at its own pads: a 100-pin QFP leaves one pad on four layers. A large four-layer board needs several hundred megabytes while it is routed (measured in Node, not in a browser). The inner layers' patterns were read by a script, not judged by a person, and the top and the bottom are still told apart by colour alone.
- Nobody has ordered or assembled a two-sided board, sent a pick & place file to an assembler, or looked at the bottom silkscreen in a viewer. That bottom parts are mirrored the right way round was read back by `pcbc` only; the meaning of `rotation` with `mirror` in IPC-2581 is its reading (it cites section 3.3 of revision C; the standard was not read here). There are no solder paste layers, no height check against what is on the other side, and no judgement of whether a two-sided board can be assembled. The automatic placement never puts a part below or two parts back to back.
- A hand-drawn connection whose part moves is laid again as the router's shortest legal path: the shape that was drawn is lost unless the move is undone, and a track cannot be dragged or re-shaped by hand. A locked track that ended on another track is left as a stub when that track is laid again. While drawing, a via too near another hole and a track that ends on no pad are still found only when the connection is stored. Copper stored before P24 in a design whose parts had already been moved away from it stays where it is.
- Nobody has opened a poured board in a Gerber viewer: several hundred abutting rectangles may show hairlines. Nobody has used route-by-hand, or moved a hand-routed part, with a screen reader or a touch screen.
- IPC-2581 has been read by `pcbc` and libxml2 only: no fabricator CAM, no other EDA tool. The schema is the copy in Diode's repository, not compared with the consortium's.
- Above roughly 75,000 mm² the routing grid coarsens to 0.5 mm and small chip pads may be unreachable.
- Nobody has had a rounded, round or L-shaped board made, and no fabricator's upload has read an outline with arcs from the Studio. The outline is one loop: no internal cut-outs, no slots, no plated or oblong mounting holes, no castellations, no panels. A polygon has one corner radius for all its corners or none, and its sharp inside corners are exported sharp, which a router bit cannot cut; nothing checks that a board can be milled. `pcbc`'s design-rule check does not notice a pad lying wholly outside the edge; the Studio's own check and the shapely reading do. On a set outline nothing makes room: parts are never moved, and a new part goes on free board on the top or beside the board. The router was measured on outlines set round parts placed for a rectangle, not on boards laid out to a round or L-shaped edge. The Board control was driven by a script only: no person, no screen reader, no touch screen.

## P21: Browser harnesses offline — DONE 2026-11-28

**Status:** `npm run studio:e2e` builds the app and runs every offline harness: 32 harnesses, 1,222 checks, about 7 minutes on an M-series Mac. The `studio-e2e` CI job runs it and passes on GitHub's Linux runner.

- [x] 27 harnesses that needed the author's live server now run over `scripts/studio-offline-harness.js` (the built app over a stand-in API) or `scripts/studio-site-harness.js` (the public site from the real server, started locally with no database). A harness that proves a server route was not ported onto the stand-in: p5a/p5b/p5c, p8g, p12-compile, p9a-history-live, magic and home-frag stay live-only. `scripts/README.md` lists both groups.
- [x] No account, password or machine path is left under `scripts/`. The live harnesses read `STUDIO_E2E_EMAIL` / `STUDIO_E2E_PASSWORD` and say so when they are unset; they were edited by reading and not run.
- [ ] `server/studio-migrate.js` still defaults `DEMO_PASSWORD` to the old harness password, and the password is in git history: rotate it.
- [x] With no database, `/api/studio/public/projects` answers an empty list and `/api/studio/public/projects/:id` answers 404. A database that is set and fails still answers `ok: false`.
