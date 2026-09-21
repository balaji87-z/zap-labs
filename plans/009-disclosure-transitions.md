# 009 — Transition-based disclosure pattern

- **Status**: DONE (amended post-verify — see note)
- **Commit**: 2460fd0
- **Severity**: MEDIUM
- **Category**: Interruptibility
- **Estimated scope**: 4 CSS sites + `js/form.js` (forgot modal), no behavior change

> Amendment: the grid-rows version shipped first but broke on multi-child
> bodies — a second child opens an implicit track (`labsBody` measured 847px
> while `hidden`). Replaced with display-collapse + `@starting-style`
> entrance. Close is instant by design; rapid toggles restart the entrance
> instead of retargeting. Verified: hidden bodies 0px, open 988px/20 rows.

## Problem

Four reversible disclosures teleport via `display` swaps with no retargetable transition:
1. Forgot-password modal — `style.css:687-695` (`.modal-overlay{display:none}` / `.show{display:flex}`), toggled `js/form.js:186-192`.
2. Labs catalog expand — `css/deck.css:1787-1796` (`labsReveal` keyframes on open), toggled `js/app-spa.js:1199-1208`.
3. Floating-overlay minimize — `css/deck.css:2668` (`.fo-body[hidden]{display:none}`), toggled `js/app-spa.js:3700-3704`.
4. Clan collapse — `css/deck.css:3180` (`.clan-collapsible-body[hidden]{display:none}`).

## Target

Per-site grid-rows pattern (animates open/close, retargets mid-motion, keeps `hidden` semantics):

```css
/* target pattern — adapt selectors per site */
.labs-catalog-body {
  display: grid;
  grid-template-rows: 1fr;
  transition: grid-template-rows 240ms cubic-bezier(0.23, 1, 0.32, 1), opacity 200ms cubic-bezier(0.23, 1, 0.32, 1);
}
.labs-catalog-body[hidden] {
  display: grid;
  grid-template-rows: 0fr;
  opacity: 0;
}
.labs-catalog-body > * { overflow: hidden; min-height: 0; }
```

1. Forgot modal: keep `.show` flex toggle; add `.modal-overlay{opacity:0;transition:opacity 200ms ease-out} .show{opacity:1}` + `.modal-card{transform:translateY(8px) scale(0.98);transition:transform 240ms ease-out} .show .modal-card{transform:none}` (curves AUDIT.md ease-out verbatim). Centered modal: no trigger origin (exempt).
2. Labs catalog: replace `labsReveal` keyframes with the grid-rows pattern; delete the keyframes if unused elsewhere (grep first).
3. fo-body / clan-collapsible-body: grid-rows pattern; keep `[hidden]` attribute semantics (override `display:none` with `display:grid` + rows as above).

## Repo conventions to follow

- `hidden`-attribute semantics preserved everywhere (a11y: content truly hidden when closed).
- 006 covers the dropdown with the same philosophy; do not merge (different trigger geometry).

## Steps

1. Forgot modal CSS (+ no JS change — `show` class already toggles).
2. Labs catalog CSS; remove keyframes only if zero remaining references.
3. fo-body + clan bodies CSS.
4. Verify each toggles via existing JS untouched.

## Boundaries

- Do NOT touch toggle JS, timing beyond the named values, or other animations.
- Do NOT add dependencies.
- If any selector doesn't match, STOP and report.

## Verification

- **Mechanical**: `npm run lint` passes.
- **Feel check**: spam each toggle — motion reverses mid-flight, never restarts; closed content is `hidden` (tab order clean).
- **Done when**: all four retarget smoothly with keyboard and mouse.
