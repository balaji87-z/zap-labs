# Intent: Hardware Lab Module (Phase 1)

**Date:** 2026-10-02
**Status:** Confirmed

## Outcome

Professional-grade Hardware Lab module — redesigned frontend, real Supabase schema, working API — native to ZAP-LABS.

## Deliverables

### 1. SQL Migration (Supabase dashboard)

Tables:
- `hardware_projects`
- `hardware_component_catalog`
- `hardware_pins`
- `hardware_nets`
- `hardware_revisions`
- `hardware_ai_changes`
- `hardware_validations`

Plus: RLS policies, indexes, seed data (15-component catalog + ESP32 Temperature Monitor demo project).

### 2. API Endpoints (`/api/hardware/*`)

- `GET /api/hardware/projects`
- `POST /api/hardware/projects`
- `GET /api/hardware/projects/:id`
- `PATCH /api/hardware/projects/:id`
- `DELETE /api/hardware/projects/:id`
- `GET /api/hardware/components` (catalog)
- `POST /api/hardware/projects/:id/components`
- `POST /api/hardware/projects/:id/nets`
- `DELETE /api/hardware/projects/:id/nets/:netId`
- `POST /api/hardware/projects/:id/ai/propose`
- `POST /api/hardware/projects/:id/ai/apply`
- `GET /api/hardware/projects/:id/validation`

Following existing ZAP-LABS conventions: `{ok,…}` responses, `safeIdParam`, rate-limit mutations, service-role writes.

### 3. Frontend Redesign (`hardware-lab.html`)

- Complete UI/UX overhaul — professional engineering-tool aesthetic (Linear/Supabase style)
- Proper type scale, 8px spacing grid, real focus states, accessible contrast
- Wired to real API with loading/error states
- Single-file no-build constraint maintained

## Why Now

Current UI is "pathetic" — all mock data, generic AI-generated look. User wants it to feel like a real product.

## Constraints

- Phase 1 only — no PCB, simulation, firmware, manufacturing
- No real LLM — AI service is an abstraction with structured proposal schema + review/apply UI
- Must not break existing ZAP-LABS functionality
- Must follow existing ZAP-LABS architecture, auth, design system, deployment

## Out of Scope

- Real LLM integration
- PCB/simulation/firmware/manufacturing features
- Modifying unrelated ZAP-LABS modules
- Creating a new standalone application or repository

## Success Criteria

- Hardware Lab appears in ZAP-LABS navigation
- User can create a project (AI Assisted / Manual / Hybrid)
- User can save and reopen projects
- User can add/move/edit components
- User can create connections
- Project state persists in Supabase
- Schematic view renders the project
- Breadboard view renders supported components
- AI integration layer exists without coupling to UI internals
- AI proposals use structured schema
- AI changes require user approval
- Validation architecture exists
- Project revisions are tracked
- Canonical project model is the single source of truth
