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

## Deferred — P13: Physical telemetry bridge (live hardware)

**Status:** deferred by the user's decision 2026-10-09 — design now, build later.
**Do not start until** ~~§5.4 (control cards)~~ DONE (2026-10-10) → ~~§4.3 (SPICE mode)~~ DONE (2026-10-12) → §7 (schematic realism) + the AI loop. §4.5 (serial monitor + analog pins) PASSED its harness on 2026-10-09 (17/17), so that gate is clear.

- [ ] Task P13-1: Pick the probe MCU + rig (supply chain)
- [ ] Task P13-2: Firmware sketch — read A0–A5/D2–D13, emit frames over USB serial
- [ ] Task P13-3: WebSerial transport + WS relay fallback
- [ ] Task P13-4: Studio receiver panel (connect/listen, post readings to the store)
- [ ] Task P13-5: Compare mode — solver prediction vs measured, divergence flagged
- [ ] Task P13-6: Mock-probe harness (studio-p13 pattern, no hardware needed)
- [ ] Task P13-7: Recording → component-characterization dataset

**Why deferred:** this is a hardware product with months of firmware + supply chain work, not a studio milestone. See tasks/plan.md "Deferred — P13" for the architecture sketch.
