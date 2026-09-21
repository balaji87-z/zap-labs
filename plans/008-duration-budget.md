# 008 — Duration budget for UI controls

- **Status**: TODO
- **Commit**: 2460fd0
- **Severity**: MEDIUM
- **Category**: Easing & duration
- **Estimated scope**: 3 files, ~12 edits (execute AFTER plan 007 — values below assume narrowed properties)

## Problem

Hoverable UI sits at 0.4–0.6s; AUDIT.md budgets buttons 100–160ms, dropdowns 150–250ms, UI under 300ms. Confirmed locations (durations only — curves handled in 007):
- `css/dashboard.css:319` `.stat-card` 0.5s; `:482` `.lab-card` 0.5s; `:683` `.badge-card` 0.4s bounce
- `css/dashboard.css:642` `.start-btn` 0.4s (button: 100–160ms)
- `css/dashboard.css:993` `.toast` 0.4s transform
- `css/dashboard.css:1420` `.badge-inner` 0.6s flip; `css/deck.css:1216` `.token-inner` 0.65s flip
- `css/deck.css:842` `.holo` 0.5s transform/box-shadow (+0.9s sheen — decorative sweep, keep)
- `css/deck.css:554,566` quiz overlay/card entrances `0.25s/0.3s ease` → ease-out (bare ease on entrance)
- `css/dashboard.css:1141` `.line-chart-dot` 0.4s → 0.2s ease-out
- `css/dashboard.css:267` `cardEntrance` 0.5s → keep duration (staggered group entrance, one-shot) but swap bounce for ease-out? NO — bounce is the product voice here; keep. (Documented exception.)
- `style.css:142` `cardEnter` 0.7s → 0.45s (login entrance, one-shot; keep its custom curve per 007 exception)
- `style.css:616` `.toast` 0.4s → match dashboard toast target
- `css/auth.css:96` `.auth-card` entrance 0.6s → 0.45s (over the 200–500ms modal budget)

## Target

Replace durations: cards/flips → `0.25s`; buttons → `0.16s`; toast transform → `0.25s`; quiz entrances → `ease-out` same durations; chart dots → `0.2s ease-out`; login/auth entrances → `0.45s`. Curves: hover/press/response motion uses `var(--ease-out)` (added in 007); flip reveals keep `var(--ease-bounce)` (deliberate product voice — flips are rare, playful moments).

## Repo conventions to follow

- Depends on 007's tokens; execute after it.

## Steps

1. Apply each duration above; keep every curve/token as 007 left it except where this plan names ease-out.
2. Flip reveals (badge/token) keep bounce curve, only duration → 0.25s? NO — flips need travel time; keep 0.6s/0.65s durations (rare, deliberate). Document as exception. Only curve stays.

## Boundaries

- Do NOT touch keyframes, delays, stagger offsets, or the sheen sweep.
- Do NOT change celebration animations (badgeReveal/levelUp — plan 013).
- If a location doesn't match, STOP and report.

## Verification

- **Mechanical**: `npm run lint` passes.
- **Feel check**: hovers feel instant-but-smooth; toasts snap; flips still read as flips in slow motion.
- **Done when**: no UI hover/press exceeds 300ms except documented flip/entrance exceptions.
