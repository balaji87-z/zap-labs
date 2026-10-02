# Spec: Hardware Lab Module (Phase 1)

## Objective

Build a professional-grade Hardware Lab module native to ZAP-LABS. Users can design IoT/electronics hardware manually, with AI assistance, on a canonical project model that future PCB/simulation/firmware features will build on.

**User:** ZAP-LABS authenticated user (cookie session via Supabase auth).
**Why:** Current hardware-lab.html is a mock-data demo with amateur UI. Needs to be a real product with real persistence.
**Success:** User can create a project, place components, wire connections, save to Supabase, reopen, and see validation results — all through a polished engineering-tool interface.

## Tech Stack

- **Frontend:** Single-file `hardware-lab.html` — React 18 (UMD), ReactDOM, Tailwind 4.3.3 (browser build), Babel standalone for JSX. All deps vendored in `vendor/hw/`.
- **Backend:** Node.js + Express (existing ZAP-LABS server in `server/index.js`).
- **Database:** Supabase (PostgreSQL) — existing ZAP-LABS Supabase instance.
- **Auth:** Existing ZAP-LABS cookie session (`/api/auth/me`, `verifyTurnstile`).
- **AI:** Service abstraction layer — structured proposal schema, no real LLM in Phase 1.

## Commands

```bash
# Run tests (existing ZAP-LABS test suite)
node server/index.test.js

# Start dev server
pm2 restart zaplabs --update-env

# Browser verification (Playwright)
NODE_PATH=node_modules node -e "..."
```

## Project Structure

```
hardware-lab.html          → Single-file frontend (redesign target)
server/hardware.js         → NEW: /api/hardware/* route handlers
server/hardware-ai.js      → NEW: AI service abstraction
docs/intent/hardware-lab.md → Confirmed intent (done)
docs/spec/hardware-lab.md   → This spec
vendor/hw/                 → Vendored frontend deps (existing)
```

## Code Style

```javascript
// API responses: { ok: true, data } or { ok: false, error: "message" }
res.json({ ok: true, project: publicView(doc) });

// ID params: always validate
const id = safeIdParam(req.params.id);
if (!id) return res.status(400).json({ ok: false, error: 'Invalid id' });

// Writes: service role only, never client-supplied user_id
const { data, error } = await supabase.from('hardware_projects').insert({ user_id: userId, ... });
```

## Testing Strategy

- **API tests:** Follow existing `server/index.test.js` pattern — spin up Express app, inject test Supabase client, assert `{ok,…}` responses.
- **Frontend:** Playwright — load page, click through create → schematic → save → reopen, assert no console errors.
- **Manual:** User runs SQL in Supabase dashboard, verifies tables exist.

## Boundaries

- **Always:** Use existing ZAP-LABS auth/session, follow `{ok,…}` convention, validate all inputs, service-role writes only.
- **Ask first:** Schema changes, new dependencies, changes to existing ZAP-LABS modules.
- **Never:** Commit secrets, modify unrelated ZAP-LABS modules, expose service key to client, create standalone app.

## Success Criteria

1. SQL migration runs cleanly in Supabase dashboard — 7 tables + RLS + indexes + seed data.
2. `GET /api/hardware/projects` returns `{ok:true, projects:[…]}` for authenticated user.
3. `POST /api/hardware/projects` creates a project, returns `{ok:true, project:{…}}`.
4. `POST /api/hardware/projects/:id/components` adds a component to a project.
5. `POST /api/hardware/projects/:id/nets` creates a net (connection).
6. `GET /api/hardware/projects/:id/validation` returns validation results.
7. `POST /api/hardware/projects/:id/ai/propose` returns structured proposal (stub).
8. `POST /api/hardware/projects/:id/ai/apply` applies approved changes.
9. `hardware-lab.html` renders with professional UI — proper spacing, typography, focus states.
10. Frontend wired to real API — creates project, places components, saves, reopens.
11. No console errors on page load or interaction.
12. Existing ZAP-LABS functionality unaffected.

## Open Questions

- None — intent confirmed, scope clear.
