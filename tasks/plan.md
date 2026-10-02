# Implementation Plan: Hardware Lab Module (Phase 1)

## Overview

Build a professional-grade Hardware Lab module native to ZAP-LABS. Three deliverables: SQL migration, API endpoints, and frontend redesign — all wired together.

## Architecture Decisions

- **Single canonical model:** All project data lives in `hardware_projects` with a JSONB `design` field containing components/nets/schematic. Avoids complex joins, matches the existing ZAP-LABS pattern of JSONB document storage.
- **API follows existing conventions:** `{ok,…}` responses, `safeIdParam`, rate-limited mutations, service-role Supabase writes.
- **AI service is a stub:** Returns structured proposals from a template. No real LLM. Schema is ready for future integration.
- **Frontend is single-file:** `hardware-lab.html` with vendored deps. No build step.

## Task List

### Phase 1: Foundation

- [ ] Task 1: Write SQL migration script
- [ ] Task 2: Create server/hardware.js — projects CRUD
- [ ] Task 3: Create server/hardware-ai.js — AI service stub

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
