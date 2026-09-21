# 006 — Dropdown scales from its trigger

- **Status**: TODO
- **Commit**: 2460fd0
- **Severity**: HIGH
- **Category**: Physicality & origin, Interruptibility
- **Estimated scope**: 1 file (`css/deck.css`), ~20 lines, no JS

## Problem

The bell-anchored notification dropdown teleports (`css/deck.css:390-406`):

```css
/* css/deck.css:390-406 — current */
.notif-dropdown {
  position: fixed;
  top: 80px;
  left: 74px;
  ...
  display: none;
  padding: 8px;
}
.notif-dropdown.open { display: block; }
```

No scale entrance, no transform-origin (it's anchored top-left under the bell), and `display` swap can't retarget on rapid toggles.

## Target

Keep the `display` toggle for layout (it removes the panel from tab order) but animate opacity + a trigger-anchored scale. `display` can't transition, so drive the motion on an always-rendered inner via `open` + a closing beat is overkill here — instead use the discretely-animatable `display` + starting-state pattern already sanctioned by the codebase's reduced-motion conventions:

```css
/* target — append after .notif-dropdown.open */
.notif-dropdown {
  transform-origin: top left;
  transition: opacity 160ms cubic-bezier(0.23, 1, 0.32, 1), transform 160ms cubic-bezier(0.23, 1, 0.32, 1);
}
@starting-style {
  .notif-dropdown.open { opacity: 0; transform: scale(0.96) translateY(-4px); }
}
.notif-dropdown.open { opacity: 1; transform: none; }
```

Wait — `@starting-style` with `display: none→block` transition requires `transition-behavior: allow-discrete` on the display swap for exit. Full target:

```css
.notif-dropdown {
  transform-origin: top left;
  opacity: 0;
  transform: scale(0.96) translateY(-4px);
  transition: opacity 160ms cubic-bezier(0.23, 1, 0.32, 1), transform 160ms cubic-bezier(0.23, 1, 0.32, 1), display 160ms allow-discrete;
}
.notif-dropdown.open { opacity: 1; transform: none; }
```

Curves are AUDIT.md `--ease-out` verbatim; 160ms sits in the dropdown 150–250ms budget; `scale(0.96)` obeys the 0.9–0.97 origin rule.

## Repo conventions to follow

- Bell sits top-left of the rail; `top left` origin matches the trigger. Focus ring conventions untouched.

## Steps

1. Append the target block after `css/deck.css` `.notif-dropdown.open` rule (keep `display` rules as-is).
2. No JS changes (`classList.toggle('open')` drives everything, retargets mid-motion natively).

## Boundaries

- Do NOT touch positioning, width, z-index, or the toggle JS.
- Do NOT apply to centered modals.
- If the `.notif-dropdown` block doesn't match, STOP and report.

## Verification

- **Mechanical**: `npm run lint` passes (CSS-only).
- **Feel check**: spam the bell — panel scales from the bell corner every time, never teleports; rapid toggles reverse mid-motion instead of restarting.
- **Done when**: origin + retarget confirmed by eye at 10% playback.
