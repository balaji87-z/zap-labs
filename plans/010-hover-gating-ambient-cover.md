# 010 — Gate touch hovers, cover ambient reduced-motion

- **Status**: TODO
- **Commit**: 2460fd0
- **Severity**: MEDIUM
- **Category**: Accessibility
- **Estimated scope**: 2 CSS files + 5 one-line animation covers

## Problem

A. No `:hover` transform is gated to hover-capable pointers (AUDIT.md: touch fires false hovers on tap). Confirmed transform hovers: `css/dashboard.css:95,346,509,658,965,771,925`, `css/auth.css:271`, `style.css:408`, `css/deck.css:115,2044,2253` (full list in audit; these move geometry).
B. Five ambient loops lack reduced-motion cover: dashboard `logoPulse` (`css/dashboard.css:60`), progress `shimmer` (`:419-426`), deck `notifPulse` (`css/deck.css:384-389`), spinners `css/auth.css:294` + `style.css:429`. (Everything else was verified covered.)

## Target

A. Wrap exactly the transform-bearing `:hover` rules:
```css
/* target pattern */
@media (hover: hover) and (pointer: fine) {
  .nav-item:hover { transform: scale(1.15) translateZ(10px); }
}
```
Move ONLY the `transform` declaration inside the gate; leave color/border/background hovers where they are (harmless on touch). Do this for each confirmed rule above.

B. Append to the existing reduced-motion blocks (dashboard reduced section ~`css/dashboard.css:279-309`, deck reduced sections, auth reduced `css/auth.css:371-381`, login `style.css:854-856`):
```css
.logo { animation: none; }
.progress-fill::after { animation: none; }
.notif-badge, .notif-dot { animation: none; } /* match the actual pulsed selector in deck.css:384-389 */
.btn-spinner { animation: none; }
```
(Read each reduced block first; extend it — never create a parallel one. For spinners under reduced motion, keep the spinner visible statically — do NOT `display:none` it, or loading state comprehension is lost.)

## Repo conventions to follow

- Reduced blocks are per-file; extend in place.
- The blanket `*` kill in tokens.css is plan 003's territory — do not touch it here.

## Steps

1. Gate the transform hovers (list above; verify each rule contains a transform before moving).
2. Extend the five reduced-motion covers.
3. Confirm spinners still render statically under emulation.

## Boundaries

- Do NOT restyle hovers, change durations, or touch keyframes.
- Do NOT gate color-only hovers.
- If a selector doesn't match, STOP and report.

## Verification

- **Mechanical**: `npm run lint` passes; `grep -c "hover: hover" css/` equals the number of gated rules.
- **Feel check**: touch emulation — taps never stick a lifted card; reduced-motion emulation — no ambient movement, spinners static-but-visible, focus fades intact (with 003 applied).
- **Done when**: both greps/behaviors confirm.
