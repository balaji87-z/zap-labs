# 003 — Scope reduced-motion to movement

- **Status**: TODO
- **Commit**: 2460fd0
- **Severity**: HIGH
- **Category**: Accessibility
- **Estimated scope**: 2 files

## Problem

Reduced-motion handling currently nukes comprehension-aiding feedback. `css/tokens.css:62-69`:

```css
/* css/tokens.css:62-69 — current */
@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after {
    animation-duration: 0.01ms !important;
    animation-iteration-count: 1 !important;
    transition-duration: 0.01ms !important;
    scroll-behavior: auto !important;
  }
}
```

And the manual toggle mirror `css/dashboard.css:1543-1547`:

```css
/* css/dashboard.css:1543-1547 — current */
body.motion-reduced *, body.motion-reduced *::before, body.motion-reduced *::after {
  animation-duration: 0.01ms !important;
  animation-iteration-count: 1 !important;
  transition-duration: 0.01ms !important;
}
```

Per AUDIT.md §6, reduced motion means fewer/gentler animations, not zero: keep opacity/color transitions (focus rings, validation states, progress fills), drop position changes. Today focus-visible rings, `.success`/`.error` input states, and progress fills snap with zero transition.

## Target

```css
/* target — tokens.css: keep the blanket kill ONLY for transform/position motion,
   restore fast opacity/color feedback */
@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after {
    animation-duration: 0.01ms !important;
    animation-iteration-count: 1 !important;
    scroll-behavior: auto !important;
  }
  *:not(.toast):not(.field input):not(.login-btn):not(.start-btn) {
    transition-duration: 0.01ms !important;
  }
  .toast, .field input, .login-btn, .start-btn {
    transition-duration: 0.12s !important;
  }
}
```

Apply the identical shape to the `body.motion-reduced` mirror in `css/dashboard.css:1543-1547` (same selectors, same 0.12s).

## Repo conventions to follow

- The `body.motion-reduced` block is the manual-toggle mirror of the media query (see `js/app-spa.js` motion toggle writing `zaplabs_motion`); both must change together.
- 0.12s keeps feedback perceptible without vestibular motion; opacity/color only.

## Steps

1. Edit `css/tokens.css:62-69` to the target (movement killed, feedback at 0.12s).
2. Mirror the identical change in `css/dashboard.css:1543-1547`.
3. Confirm the per-component reduced blocks (gyro, glitch, charts, badges) still work — they set `animation: none` explicitly and are unaffected.

## Boundaries

- Do NOT touch component-level `animation: none` rules, JS reduced branches, or the 3D skip logic.
- Do NOT raise 0.12s or extend the keep-list beyond focus/state/progress controls.
- If either block doesn't match, STOP and report.

## Verification

- **Mechanical**: `npm run lint` passes.
- **Feel check**: with reduced-motion emulated, tab through the login form — focus rings still fade in; submit with empty email — the error state still transitions; ambient loops and card motion are dead.
- **Done when**: movement gone, feedback transitions present, lint clean.
