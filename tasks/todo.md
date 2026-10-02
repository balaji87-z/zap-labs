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
