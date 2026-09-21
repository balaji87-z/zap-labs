# Animation fix plans

Specs for the motion audit findings. Each plan is self-contained for a zero-context executor: exact paths, verbatim excerpts, exact target values, boundaries, verification.

| # | Plan | Severity | Status | Depends on |
|---|------|----------|--------|------------|
| 001 | [exit-easing-ease-out](001-exit-easing-ease-out.md) | HIGH | DONE | — |
| 002 | [interruptible-page-transitions](002-interruptible-page-transitions.md) | HIGH | DONE | — |
| 003 | [reduced-motion-scoping](003-reduced-motion-scoping.md) | HIGH | DONE | — |
| 004 | [bloom-quality-gate](004-bloom-quality-gate.md) | HIGH | DONE | — |
| 005 | [camera-var-write-gate](005-camera-var-write-gate.md) | HIGH | DONE | — |
| 006 | [dropdown-trigger-origin](006-dropdown-trigger-origin.md) | HIGH | DONE | — |
| 007 | [tokens-and-transition-all](007-tokens-and-transition-all.md) | MEDIUM | DONE | — |
| 008 | [duration-budget](008-duration-budget.md) | MEDIUM | DONE | 007 (tokens) |
| 009 | [disclosure-transitions](009-disclosure-transitions.md) | MEDIUM | DONE | — |
| 010 | [hover-gating-ambient-cover](010-hover-gating-ambient-cover.md) | MEDIUM | DONE | 003 (don't overlap reduced handling) |
| 011 | [press-feedback](011-press-feedback.md) | MEDIUM | DONE | — |
| 012 | [composite-only-animation](012-composite-only-animation.md) | MEDIUM | DONE | — |
| 013 | [celebration-feel-check](013-celebration-feel-check.md) | LOW | DONE | — |

Recommended execution order: 001 → 005 → 006 → 002 → 003 → 010 → 009 → 007 → 008 → 011 → 004 → 012 → 009-already → 013 last (feel-checks benefit from all other motion being final). Note 010 after 003 to avoid touching the same reduced blocks twice; 008 after 007 for tokens.
