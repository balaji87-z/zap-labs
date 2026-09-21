# 002 — Interruptible page transitions

- **Status**: TODO
- **Commit**: 2460fd0
- **Severity**: HIGH
- **Category**: Interruptibility
- **Estimated scope**: 1 file (`js/app-spa.js`), ~25 lines

## Problem

Every SPA navigation runs fixed WAAPI tweens with no cancel (`js/app-spa.js:109-128`):

```js
// js/app-spa.js:109-128 — current (exact)
  const exit = container.animate(
    [
      { opacity: 1, transform: 'translateZ(0) rotateY(0)' },
      { opacity: 0, transform: `translateZ(70px) rotateY(${dir * 5}deg)` },
    ],
    { duration: 180, easing: 'cubic-bezier(0.4, 0, 1, 1)', fill: 'forwards' }
  );
  exit.onfinish = () => {
    container.innerHTML = html;
    const enter = container.animate(
      [
        { opacity: 0, transform: `translateZ(-90px) rotateY(${dir * -5}deg)`, filter: 'blur(3px)' },
        { opacity: 1, transform: 'translateZ(0) rotateY(0)', filter: 'blur(0)' },
      ],
      { duration: 320, easing: 'cubic-bezier(0.175, 0.885, 0.32, 1.275)' }
    );
    enter.onfinish = () => exit.cancel(); // release fill:forwards
    if (callback) callback();
  };
```

Three defects: exit easing `cubic-bezier(0.4, 0, 1, 1)` is ease-in-shaped on an exit; enter is 320ms bounce (over the ≤250ms budget implied by AUDIT.md UI guidance and on the highest-frequency action in the app — page nav); rapid nav stacks animations because nothing cancels in-flight work.

## Target

```js
// target — same shape, retargetable, ease-out both phases
  if (container.__pageAnim) { try { container.__pageAnim.cancel(); } catch (_) {} }
  const exit = container.animate(
    [
      { opacity: 1, transform: 'translateZ(0) rotateY(0)' },
      { opacity: 0, transform: `translateZ(70px) rotateY(${dir * 5}deg)` },
    ],
    { duration: 160, easing: 'cubic-bezier(0.23, 1, 0.32, 1)', fill: 'forwards' }
  );
  container.__pageAnim = exit;
  exit.onfinish = () => {
    container.innerHTML = html;
    const enter = container.animate(
      [
        { opacity: 0, transform: `translateZ(-90px) rotateY(${dir * -5}deg)`, filter: 'blur(3px)' },
        { opacity: 1, transform: 'translateZ(0) rotateY(0)', filter: 'blur(0)' },
      ],
      { duration: 240, easing: 'cubic-bezier(0.23, 1, 0.32, 1)' }
    );
    container.__pageAnim = enter;
    enter.onfinish = () => { exit.cancel(); container.__pageAnim = null; };
    if (callback) callback();
  };
```

Curves are AUDIT.md `--ease-out` verbatim. Keep the reduced-motion early return above untouched.

## Repo conventions to follow

- `container.__pageAnim` namespacing matches the file's ad-hoc element-attached state style; no new deps.

## Steps

1. In `js/app-spa.js`, apply the target block exactly.
2. Keep the `prefers-reduced-motion` early return and `callback()` ordering unchanged.

## Boundaries

- Do NOT touch the keyframe shapes, blur values, `DeckScene`/camera code, or `navDir`.
- Do NOT convert to CSS transitions (WAAPI cancel is the sanctioned retarget mechanism here).
- If the block doesn't match, STOP and report.

## Verification

- **Mechanical**: `npm run lint` passes; `node --test js/*.test.js` passes.
- **Feel check**: spam nav clicks across pages — no stacked/ghost renders, each nav visibly interrupts the last; enter feels snappy, never bouncy.
- **Done when**: rapid navigation shows exactly one settle per click.
