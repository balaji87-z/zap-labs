# 011 — Press feedback everywhere pressable

- **Status**: TODO
- **Commit**: 2460fd0
- **Severity**: MEDIUM
- **Category**: Physicality & origin
- **Estimated scope**: 3 CSS files, ~14 rules, one declaration each

## Problem

Zero `:active` press feedback repo-wide (AUDIT.md: `transform: scale(0.97)` on `:active`, 160ms ease-out, subtle 0.95–0.98). Confirmed pressable-without-feedback: `.toggle-btn` (dashboard.css:440), `.filter-btn` (:1036), `.lab-card` (:476), `.badge-card` (:1410), `.logout-btn` (:950), `.launch-level` (deck.css:2030), `.labs-cover` (:1720), `.notif-accept` (:507), `.term-tab` (:1295), `.token` (:1205), `.cancel-btn` (style.css:720), `.quiz-badge` (:2129), `.discussion-toggle` (:2808).

## Target

Append to each rule (or grouped where selectors share a block):
```css
/* target pattern — exact values */
.toggle-btn:active { transform: scale(0.97); transition: transform 160ms cubic-bezier(0.23, 1, 0.32, 1); }
```
Curve is AUDIT.md ease-out verbatim. For cards that already transform on hover (lab-card, badge-card flip, token flip), `:active` scale composes with the hover transform — put the `:active` rule AFTER the hover rule so it wins during press, and keep its own 160ms transition (do not inherit the 0.5s hover transition or the press will feel drunk).

## Repo conventions to follow

- Existing `:active` exemplar: `.login-btn:active`, `.start-btn:active`-style rules already in the codebase — imitate their placement (directly after hover).
- Cards keep hover transforms; active only adds the press scale.

## Steps

1. Add one `:active` rule per listed selector (13 rules).
2. Verify ordering beats hover transforms on press.

## Boundaries

- Do NOT change hover styles, durations, or add new tokens (curve is inline per AUDIT.md verbatim allowance; 007's token pass may later absorb it — note in README).
- Do NOT add press to non-pressable elements.
- If a selector doesn't match, STOP and report.

## Verification

- **Mechanical**: `npm run lint` passes; `grep -c ":active" css/dashboard.css css/deck.css style.css` increases by 13.
- **Feel check**: press-and-hold every control — immediate subtle squash, clean release; flip cards still complete their flip.
- **Done when**: all 13 press, none feel laggy.
