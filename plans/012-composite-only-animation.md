# 012 — Layout-property animations to transforms

- **Status**: TODO
- **Commit**: 2460fd0
- **Severity**: MEDIUM
- **Category**: Performance
- **Estimated scope**: 2 CSS files + `js/login-bg.js`, ~8 edits

## Problem

Animations driving layout/paint instead of composite (AUDIT.md §5: transform + opacity only):
1. Sheen sweeps animating `left`: `css/dashboard.css:235+248` (card-3d), `:505+518` (lab-card), `:654+665` (start-btn). The `::before` gradient slides via `left: -100% → 100%/0`.
2. `css/dashboard.css:408` `.progress-fill` `transition: width 1s`; `:1365` `.xp-fill` width 1.2s.
3. `css/deck.css:1326` `.term-line` typewriter animates `width` (0→100% stepped).
4. `js/login-bg.js:238-243` writes 1400 star attributes + upload per frame.

## Target

1. Sheens: replace `left` positioning with `transform: translateX()`. Exact pattern per sheen (card-3d example):
```css
/* css/dashboard.css:235 target */
.card-3d::before { transform: translateX(-110%); transition: transform 0.6s cubic-bezier(0.23, 1, 0.32, 1); }
/* :248 target */
.card-3d:hover::before { transform: translateX(110%); }
```
Keep each sheen's existing duration; only the animated property changes (left→transform) and the easing becomes AUDIT.md ease-out verbatim. Replicate for lab-card (`:505/:518`, 0.7s), start-btn (`:654/:665`, 0.5s). The `::before` needs `left: 0` retained for positioning with the transform doing the motion.
2. Progress fills: `width` → `transform: scaleX()` with `transform-origin: left`. `.progress-fill` and `.xp-fill` keep their animated `width` style/JS API untouched — wrap: set the fill to `width: 100%; transform: scaleX(var(--p, 0))` and change JS width-setters to set `--p`. GREP FIRST: find JS setting `.style.width` on these fills (`app-spa.js` progress code). If the setter is `el.style.width = pct%`, change to `el.style.setProperty('--p', pct/100)`. If no JS setter exists (pure CSS var `--w`/`--target-w`), convert that var's consumption to scaleX instead.
3. Terminal typewriter: keep the stepped typing LOOK (product voice) but drive `clip-path: inset(0 100% 0 0 → 0 0 0 0)` with the same `steps(42)` timing instead of `width`. Same visual, composite-only.
4. Login stars: halve to 700 and stride updates across frames (even/odd index alternating frames) — imperceptible at streak speed, halves per-frame attribute churn. (`STAR_COUNT` 1400→700 in `js/login-bg.js:18` + parity stride in the loop.)

## Repo conventions to follow

- Sheen `::before` pattern is identical in three places — same transform swap thrice.
- login-bg stride must not touch the wrap logic (`z > 10` reset).

## Steps

1. Three sheen swaps. 2. Progress scaleX conversion (grep setters first). 3. Typewriter clip-path. 4. Star count + stride.
2. (Numbering intended: execute in listed order.)

## Boundaries

- Do NOT change durations, easings (except the ease-out verbatim where converting), delays, or visuals — pixel-identical motion, cheaper pipeline.
- Do NOT touch the 3D render loops beyond the star stride.
- If a setter/selector doesn't match, STOP and report.

## Verification

- **Mechanical**: `npm run lint` passes; `grep -n "transition: left\|transition: width" css/` returns nothing on animated rules.
- **Feel check**: sheens sweep identically; progress fills grow identically; terminal types identically; login warp identical at a glance.
- **Done when**: DevTools Performance shows no Layout events from these elements during their animations.
