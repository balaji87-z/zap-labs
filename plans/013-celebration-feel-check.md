# 013 — Celebration and entrance feel-check tunes

- **Status**: TODO
- **Commit**: 2460fd0
- **Severity**: LOW
- **Category**: Physicality, Cohesion
- **Estimated scope**: 2 CSS files, tune-only

## Problem

Three deliberate-effect candidates to confirm in slow motion rather than assume broken:
1. Celebration opens at `scale(0.3–0.4)` (`css/dashboard.css:1466` badgeReveal, `:1507` levelUpSpin, `css/deck.css:1268` tokenReveal) vs AUDIT.md's 0.9–0.97 target. These are rare delight moments where visible pop may be intended.
2. `.term-line` stagger 350ms/item (`css/deck.css:1324`) vs the 30–80ms token — but it IS the terminal typing effect, arguably the product voice.
3. `.auth-card` entrance 600ms (`css/auth.css:96`) vs the 200–500ms modal budget.

## Target

Feel-check each at 10% playback (DevTools Animations panel) and apply only what feels wrong:
- Celebrations: if the pop reads cheap, raise opens to `scale(0.85)` keeping the spin/travel; if it reads joyful, keep and document as intended.
- Terminal stagger: keep 350ms if lines read as typing; drop to 3 lines max staggered (rest instant) if the log feels slow to resolve.
- auth-card: 600ms → 450ms only if entry drags; keep bounce curve either way.

## Repo conventions to follow

- Document kept exceptions inline (`/* deliberate: … */`) so the next audit doesn't re-litigate them (skill Hard Rule 5).

## Steps

1. Slow-motion check all three; tune only failures; comment keeps.
2. No other edits.

## Boundaries

- Do NOT touch anything else. This plan may legitimately result in zero diff + three comments.

## Verification

- **Mechanical**: `npm run lint` passes.
- **Feel check**: the three moments feel intentional at full speed and 10% speed.
- **Done when**: each has a verdict (tuned or documented-kept).
