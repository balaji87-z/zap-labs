# Implementation Plan: Hardware Lab Module (Phase 1)

## Overview

Build a professional-grade Hardware Lab module native to ZAP-LABS. Three deliverables: SQL migration, API endpoints, and frontend redesign — all wired together.

## Architecture Decisions

- **Single canonical model:** All project data lives in `hardware_projects` with a JSONB `design` field containing components/nets/schematic. Avoids complex joins, matches the existing ZAP-LABS pattern of JSONB document storage.
- **API follows existing conventions:** `{ok,…}` responses, `safeIdParam`, rate-limited mutations, service-role Supabase writes.
- **AI service is a stub:** Returns structured proposals from a template. No real LLM. Schema is ready for future integration.
- **Frontend is single-file:** `hardware-lab.html` with vendored deps. No build step.

> Update 2026-11-29: two of these no longer hold. The frontend is ZapLabs Studio, a Vite + React + TypeScript app in `studio/app` whose built `dist` is committed and served; `hardware-lab.html` was retired into it (P8g) and is no longer in the repo. The agent is still scripted (`server/hardware-ai.js`), and P31 below plans a language model behind the same proposal schema, off unless a key is set.

## Task List

> Update 2026-11-29: this list is the original plan, kept as written. Tasks 1 to 3 are done. The API tasks (4 to 7) shipped in `server/hardware.js` and `server/hardware-ai.js`. The frontend tasks (8 to 13) were written against `hardware-lab.html` and are superseded: that work lives in the Studio. Task by task: `tasks/todo.md`.

### Phase 1: Foundation

- [x] Task 1: Write SQL migration script
- [x] Task 2: Create server/hardware.js — projects CRUD
- [x] Task 3: Create server/hardware-ai.js — AI service stub

### Checkpoint: Foundation
- [ ] SQL runs cleanly in Supabase dashboard
- [ ] Projects CRUD endpoints respond correctly

### Phase 2: Core API

- [ ] Task 4: Components endpoint (catalog + project components)
- [ ] Task 5: Nets endpoint (connections)
- [ ] Task 6: Validation endpoint
- [ ] Task 7: AI propose/apply endpoints

### Checkpoint: Core API
- [ ] All endpoints respond with correct shapes
- [ ] RLS blocks unauthorized access

### Phase 3: Frontend Redesign

- [ ] Task 8: Redesign hardware-lab.html — layout, typography, spacing
- [ ] Task 9: Wire frontend to real API — projects list, create, load
- [ ] Task 10: Schematic editor wired to API
- [ ] Task 11: Component catalog + properties panel
- [ ] Task 12: AI proposal UI (review/apply)

### Checkpoint: Frontend
- [ ] Page renders with professional UI
- [ ] Create → save → reopen flow works end-to-end

### Phase 4: Integration + Polish

- [ ] Task 13: Browser verification (Playwright)
- [ ] Task 14: Commit

### Checkpoint: Complete
- [ ] All acceptance criteria met
- [ ] No console errors
- [ ] Existing ZAP-LABS functionality unaffected

## Risks and Mitigations

| Risk | Impact | Mitigation |
|------|--------|------------|
| SQL migration fails in Supabase | High | Test locally first, provide rollback statements |
| Frontend too ambitious for single file | Medium | Keep components simple, use inline styles |
| AI stub too complex | Low | Minimal template-based proposals |

## Open Questions

- None — intent confirmed, spec approved.

## Deferred — P13: Physical Telemetry Bridge (live hardware)

> Update 2026-11-27: the software parts below are built and tested against a mock probe (firmware, transports, receiver panel, compare mode, harness, and recordings turned into measured part models). No physical board has been connected yet. Status and what is still open: `tasks/todo.md`, P13; usage: `studio/probe/README.md`. Since then: a potentiometer's position and an inductor's winding resistance, a browser-local part library, and a bench kit for the first real board (`studio/probe/BENCH.md`). Then a fast-capture mode in the firmware, and with it ESR and inductance.

Recorded 2026-10-09 from the user's "simulate it live with real-time activity" vision — the physical-board half (option b), **explicitly deferred by the user** until the studio (§4.5/§5.4/§4.3/§7 + the AI loop) is complete. Design now, build later. This is a hardware product with months of firmware + supply chain work — not a studio milestone. Do not promote it into the active sequence.

### The idea
A probe/scope bridge: real telemetry from a physical board streaming into ZapLabs, so the live solver and the live board can be compared, and the "AI-assisted hardware" loop can close against real component behaviour.

### Proposed architecture (design sketch only)
1. **Firmware sketch** on a cheap probe MCU (e.g. an Arduino/Nano/ESP32-C3) that:
   - reads analog channels (A0–A5) + digital pins (D2–D13),
   - polls on a fixed interval (e.g. 100 Hz),
   - emits a compact binary or JSON frame over USB serial.
2. **Transport:** WebSerial (Chromium — the target host) with a WebUSB fallback, or a WebSocket relay for browsers without either.
3. **Studio receiver:** a new panel (next to Serial monitor) that lists, connects to, and receives frames; posts pin/A values into the store as live readings.
4. **Solver coupling:** live readings drive a "compare mode" — the solver's predicted node voltages vs. the probe's measured ones, side by side, with divergence flagged. This is the moat: nobody else has an in-browser solver that can be checked against a real board.
5. **Dataset:** frames could be recorded to build a component-characterization dataset (the §AI-loop's real differentiator — real Vf curves, real ESR, real tolerances).

### Blockers to revisit later
- Needs a chosen probe MCU + a physical test rig — supply chain. Later.
- Needs WebSerial permissions/CSP review + Caddyfile headers. Later.
- No driver story for browsers without WebSerial (Safari/Firefox) — ship Chromium-first or use the WS relay.
- Does not fit the current studio's auth/project model (live hardware has no "project id") — model it as a run-scoped accessory, like the probe chip.
- Probably needs its own harness: a mock probe (Node serial emulation) to test the receiver without hardware. Follow the `studio-p10c` pattern.

## P18–P22: Fabrication export

> Built 2026-11-27 and 28: one board model with real land patterns (passives, IC packages, three dev boards, the catalog's sensors), a two-layer autorouter with rip-up, an optional ground pour and routing by hand, a separate copper check, and Gerber + drill, pick and place, STL, STEP and IPC-2581 exports, each read back by tools that are not the Studio. No board has been fabricated. Status and what is still open: `tasks/todo.md`, P18–P22; how it works and what was checked: `studio/FABRICATION.md`.

## P23–P27: More of the board

> Built 2026-11-28, after the export above: fine-pitch packages (TQFP, LQFP, QFN, TSSOP, SSOP, MSOP) and makers' boards as land patterns (P23); hand-drawn and locked copper that follows its part when the part moves (P24); parts on the bottom side (P25); a board outline and mounting holes set by the user (P26); four copper layers with inner planes (P27). No board has been fabricated. Status, numbers and what is still open: `tasks/todo.md`, under P18–P22; how it works: `studio/FABRICATION.md`.

## P21: Browser harnesses

> 2026-11-28: `npm run studio:e2e` runs 32 browser harnesses with no server, database or credentials, and CI runs it. Which harnesses still need a live server: `scripts/README.md`.

## P28–P31: 3D bench, deeper simulation, model-backed agent (P28 under way; P29 to P31 not started)

> Planned 2026-11-28 at the owner's request: transistor, MOSFET and op-amp models (P28); I2C, SPI and virtual devices on the simulated Uno, with a logic analyzer (P29); a WebGL 3D board and breadboard that run the simulation (P30); a language model behind the existing propose, verify, apply loop, off unless a key is set (P31, which reverses the earlier "no live LLM" decision). The comparison with today's build, what is and is not in reach, and 62 small tasks with exact instructions: `tasks/plan-studio-3d-sim-agent.md`.

> Update 2026-12-01: of P28's 17 tasks, A-01 to A-09 and steps 1 and 2 of A-10 are built: A-01 to A-05 (symbols for the diode, inductor, NPN and PNP transistor, N and P MOSFET and op-amp; quick-add for a diode, a transistor, a MOSFET and an op-amp), and so is A-06: `studio/app/src/canvas/devices.ts` holds the model parameters of seven transistors, eight MOSFETs and six op-amps and comparators, each row with its datasheet named beside it. Where a datasheet does not state what the plan asks for, the file says what was entered instead: a transistor's gain is the lowest the sheet guarantees, a MOSFET's threshold is the middle of its two limits on four sheets, and the LM393 comparator carries a note. A-07 is built too: the solver knows the three kinds of part by the symbol they are drawn as. A-08 is built: the DC solver models a transistor (Ebers-Moll, NPN and PNP), so a transistor switch or follower solves at DC and during Run, and the result names its state (off, active, saturated). A-09 is built: the DC solver models a MOSFET (level 1, N and P channel), so an Uno pin switches an LED through a MOSFET at DC and during Run, and the result names its state (off, triode, saturation); a MOSFET whose gate nothing holds is left out and said to be floating. Of A-10, the op-amp in the DC solver, steps 1 and 2 are built: an op-amp is found by its five pins, and one with no supply, an input or its output on nothing says why it cannot be solved; one wired right is solved at DC and during Run, its output set by its two inputs and stopped short of its supply pins by the datasheet's figures, so a follower, an amplifier stage, a comparator and an op-amp with a diode or a transistor in its feedback all solve. Its inputs take no current, and what its output gives or takes is in the current of the supply on V+ or V−. An op-amp with an input or a supply pin on a net that nothing holds, with its output wired straight to ground, a supply, its own supply pin or another op-amp's output, or with less across its supply pins than its output stops short of them, is left out and says which; one with positive feedback that could rest at either limit says that the output shown is the point between the two. The result does not yet list the op-amp itself, with its output current and whether it is at a limit, and does not warn of an output current above the part's (steps 4 and 5; step 3, a smooth limit, is not needed for the solve to settle). An op-amp, a transistor and a MOSFET are still left open and named in a transient or an AC sweep. A transistor and a MOSFET are numbered Q on the schematic, the board and in every exported file, and a pin driven HIGH on a part with no model no longer stops the solve of the rest of the board. Next is step 3 of A-10. P29, P30 and P31 are not started.
