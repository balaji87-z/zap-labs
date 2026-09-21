# 001 — Exit easing ease-in to ease-out

- **Status**: TODO
- **Commit**: 2460fd0
- **Severity**: HIGH
- **Category**: Easing & duration
- **Estimated scope**: 1 file, 1 line

## Problem

Exiting UI must start fast. `css/dashboard.css:1487` uses `ease-in`, which starts slow at the exact moment the user is watching:

```css
/* css/dashboard.css:1487 — current */
.levelup-overlay.closing { animation: overlayOut 0.3s ease-in forwards; }
```

## Target

```css
/* target */
.levelup-overlay.closing { animation: overlayOut 0.3s cubic-bezier(0.23, 1, 0.32, 1) forwards; }
```

Curve is AUDIT.md `--ease-out` copied verbatim, not approximated.

## Repo conventions to follow

Easing tokens live in `css/tokens.css` (`--ease-bounce`, `--ease-smooth`). This keyframe animation cannot consume a var easing cleanly across all parsers in this codebase's convention (all keyframe animations here use literal curves), so inline the literal curve.

## Steps

1. In `css/dashboard.css:1487`, replace `ease-in` with `cubic-bezier(0.23, 1, 0.32, 1)`.

## Boundaries

- Do NOT touch any other animation or the `overlayOut` keyframes.
- Do NOT change duration (300ms is inside the 200–500ms modal budget).
- If the line doesn't match, STOP and report instead of improvising.

## Verification

- **Mechanical**: `npm run lint` passes; `grep -n "ease-in[^o-]" css/dashboard.css` returns nothing (excluding `ease-in-out`).
- **Feel check**: trigger a level-up, dismiss mid-entrance — the overlay snaps away instead of lingering.
- **Done when**: grep is clean and lint passes.
