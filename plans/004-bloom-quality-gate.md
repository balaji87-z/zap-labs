# 004 — Bloom quality gate

- **Status**: TODO
- **Commit**: 2460fd0
- **Severity**: HIGH
- **Category**: Performance
- **Estimated scope**: 2 files (`js/three-bg.js`, `js/login-bg.js`), ~20 lines

## Problem

Fullscreen UnrealBloom composes every rAF frame underneath scrolling frosted glass (`js/three-bg.js:502` + `:1224` `composer.render()`; `js/login-bg.js:170` + `:255`). That is the single most expensive per-frame paint in the repo, always on, on every device.

```js
// js/three-bg.js:475-492 — current setupBloom (always full-res, always on)
const size = new THREE.Vector2(window.innerWidth, window.innerHeight);
const composer = new EffectComposer(this.renderer);
composer.addPass(new RenderPass(this.scene, this.camera));
this.bloom = new UnrealBloomPass(size, BLOOM_STRENGTH, BLOOM_RADIUS, BLOOM_THRESHOLD);
composer.addPass(this.bloom);
this.composer = composer;
```

## Target

Render bloom at half resolution and skip it where it can't be appreciated:

```js
// target — in setupBloom, both files (login-bg uses strength 0.85, radius 0.55, threshold 0.55)
const size = new THREE.Vector2(window.innerWidth, window.innerHeight);
const composer = new EffectComposer(this.renderer);
composer.addPass(new RenderPass(this.scene, this.camera));
this.bloom = new UnrealBloomPass(size, BLOOM_STRENGTH, BLOOM_RADIUS, BLOOM_THRESHOLD);
composer.addPass(this.bloom);
this.composer = composer;
// NEW: quality gate — populated once per session
this.bloomOK = !window.matchMedia('(prefers-reduced-motion: reduce)').matches
  && !window.matchMedia('(prefers-reduced-transparency: reduce)').matches
  && Math.min(window.innerWidth, window.innerHeight) >= 500
  && !(navigator.connection && navigator.connection.saveData);
```

And in each frame loop, replace the render call:

```js
// target — three-bg.js loop (same shape in login-bg.js loop)
if (this.composer && this.bloomOK) this.composer.render();
else this.renderer.render(this.scene, this.camera);
```

Half-resolution: after constructing the composer, add `composer.setPixelRatio ? composer.setPixelRatio(Math.min(window.devicePixelRatio, 1) * 0.5) : null;` — guard with existence check since EffectComposer versions differ; if the method is absent, skip silently (no error).

## Repo conventions to follow

- Resilient-enhancement style: try/catch, never throws (see existing setupBloom catch). The gate must fail open to direct rendering.
- `zaplabs_motion` localStorage flag already gates boot; this gates per-frame cost.

## Steps

1. `js/three-bg.js` setupBloom + loop render call → target.
2. `js/login-bg.js` setupBloom + loop render call → target (keep its 0.85/0.55/0.55 values).
3. Keep `onResize` composer.setSize calls unchanged.

## Boundaries

- Do NOT change bloom strength/radius/threshold values or scene contents.
- Do NOT touch visibility start/stop logic.
- If setupBloom bodies differ from the excerpt, STOP and report.

## Verification

- **Mechanical**: `npm run lint` passes.
- **Feel check**: desktop — bloom glow still visible on rings/mech; emulated small viewport — direct render, no glow, identical layout; `prefers-reduced-transparency` — no composer path.
- **Done when**: gate verified in all three states via computed screenshot comparison (glow present / absent).
