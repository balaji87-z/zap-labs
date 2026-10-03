# studio/site/vendor — runtime ESM/UMD copies for the static studio site

The studio site is **no-build** (static HTML + vendored ES modules + import map),
so runtime dependencies are copied here from `node_modules` (source map
comments stripped to keep them clean):

| File                   | Package                       | Version | Used via                          |
| ---------------------- | ----------------------------- | ------- | --------------------------------- |
| `gsap.min.js`          | gsap                          | 3.15.0  | classic `<script>` (window.gsap)  |
| `ScrollTrigger.min.js` | gsap                          | 3.15.0  | classic `<script>` (site pages)   |
| `SplitText.min.js`     | gsap                          | 3.15.0  | classic `<script>` (site pages)   |
| `split-type.mjs`       | split-type                    | 0.3.4   | import map → `split-type`         |
| `lenis.mjs`            | lenis                         | 1.3.26  | import map → `lenis` (P2 smooth)  |
| `barba-core.mjs`       | @barba/core                   | 2.10.3  | import map → `@barba/core` (P2)   |
| `barba-prefetch.mjs`   | @barba/prefetch               | 2.2.0   | import map → `@barba/prefetch`    |

Do not edit these by hand — re-copy from `node_modules` when bumping versions:

```bash
npm i -E lenis@<v> split-type@<v> @barba/prefetch@<v>   # at repo root
cp node_modules/lenis/dist/lenis.mjs studio/site/vendor/
cp node_modules/split-type/dist/index.js studio/site/vendor/split-type.mjs
cp node_modules/@barba/core/dist/barba.mjs studio/site/vendor/
cp node_modules/@barba/prefetch/dist/barba-prefetch.modern.mjs studio/site/vendor/barba-prefetch.mjs
```

This directory is separate from `vendor/hw/` (the hardware-lab runtime, retired
in P8) because the studio host only serves files under `studio/site/`.
