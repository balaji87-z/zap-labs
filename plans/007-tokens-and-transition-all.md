# 007 — Tokenize easings, narrow transition-all

- **Status**: TODO
- **Commit**: 2460fd0
- **Severity**: MEDIUM
- **Category**: Cohesion & tokens, Performance
- **Estimated scope**: 4 files, ~25 edits

## Problem

Two tokens exist (`css/tokens.css:51-52` `--ease-bounce`, `--ease-smooth`) while ~12 hand-typed copies of the same two curves float free, and 19 rules use `transition: all` (AUDIT.md: always a finding — animates unintended properties off-GPU).

## Target

1. Add to `css/tokens.css` (AUDIT.md values verbatim):
```css
--ease-out: cubic-bezier(0.23, 1, 0.32, 1);
--ease-in-out: cubic-bezier(0.77, 0, 0.175, 1);
```
2. Replace every literal `cubic-bezier(0.175, 0.885, 0.32, 1.275)` with `var(--ease-bounce)` and every literal `cubic-bezier(0.4, 0, 0.2, 1)` with `var(--ease-smooth)` in `css/dashboard.css`, `css/deck.css`, `style.css` (keep durations/property lists untouched in this step).
3. Narrow each `transition: all <dur> <curve>` to the properties its paired `:hover`/`:focus`/`.open`/`.show` rule actually changes. Mechanical rule: read the state rule in the same file; list exactly those properties (almost always a subset of `transform, box-shadow, border-color, background-color, color, opacity`). Locations: `css/dashboard.css:78,136,220,319,451,482,642,683,744,768,922,936,962,1018,1045`; `css/deck.css:250,304,1306,1365,1591,1694,2010,2424,2735,2913,3017`; `style.css:616`. Example:
```css
/* css/dashboard.css:78 — current */
.nav-item { transition: all 0.2s cubic-bezier(0.175, 0.885, 0.32, 1.275); }
/* target */
.nav-item { transition: transform 0.2s var(--ease-bounce), background-color 0.2s var(--ease-bounce), color 0.2s var(--ease-bounce); }
```
(Verify against `:93-99` hover: background, color, transform. If the state rule changes other properties, include exactly those instead and note the deviation.)

## Repo conventions to follow

- Tokens live in `css/tokens.css:51-52`; exemplar: existing `var(--ease-bounce)` uses (e.g. badge flip `dashboard.css:1420`).
- `style.css:142` `cardEnter cubic-bezier(0.16,1,0.3,1)` is intentionally distinct (entrance) — leave it.

## Steps

1. Add the two tokens.
2. Literal-curve swap across the three CSS files.
3. Narrow each `transition: all` per the mechanical rule.
4. `grep -rn "transition: all" css/ style.css` must return nothing; `grep -rho "cubic-bezier([^)]*)" css/ style.css | sort | uniq -c` must show only token defs + the cardEnter exception.

## Boundaries

- Do NOT change durations, delays, keyframes, or behavior in this plan (durations are plan 008).
- Do NOT touch `js/` files.
- If any location doesn't match its description, STOP and report.

## Verification

- **Mechanical**: the two greps above; `npm run lint` passes; visual diff of every touched hover must be pixel-identical (only the timing function source changed).
- **Feel check**: hover cards/buttons — identical motion, no new jank.
- **Done when**: greps clean, lint clean, no visual change.
