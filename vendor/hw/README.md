# vendor/hw — vendored frontend deps for hardware-lab.html (no CDN at runtime)

Pinned versions (all verified working together — upgrade with care):

| File | Package | Notes |
|---|---|---|
| react.mjs | react@18.3.1 | |
| jsx-runtime.mjs | react@18.3.1/jsx-runtime | separate entry point |
| react-dom.mjs | react-dom@18.3.1 | scheduler inlined |
| client.mjs | react-dom@18.3.1/client | imports bare `react-dom` |
| scheduler.mjs | scheduler@0.23.2 | React 18.3's own (NOT fiber's ^0.21 range — API-compatible) |
| reconciler.mjs | react-reconciler@0.27.0 | fiber's tree |
| reconciler-constants.mjs | react-reconciler@0.27.0/constants | separate entry point |
| its-fine.mjs | its-fine@1.2.5 | |
| zustand.mjs | zustand@3.7.2 | fiber 8.15 needs zustand v3, NOT v5 |
| suspend-react.mjs | suspend-react@0.1.3 | |
| react-use-measure.mjs | react-use-measure@2.1.7 | |
| three.mjs | three@0.160.0 | |
| maath.mjs | maath@0.6.0 | r3pp dep |
| three-stdlib.mjs | three-stdlib@2.36.1 | r3pp dep (2.4 MB, largest file) |
| fiber.mjs | @react-three/fiber@8.15.19 | externals: react, react-dom, three + all of the above |
| postprocessing.mjs | postprocessing@6.36.3 | externals: three |
| r3pp.mjs | @react-three/postprocessing@2.16.3 | externals incl. fiber (MUST stay v8 — esm.sh resolves `>=8.0` to v9, which crashes React 18) |
| buffer/process/events/tty/async_hooks.mjs | Node polyfills (via esm.sh `/node/*`) | needed by bundled CJS remnants |
| tailwind-browser.js | @tailwindcss/browser@4.3.3 | pinned (was floating `@4`); single-file compiler |
| barba.umd.js | @barba/core@2.10.3 | UMD dist copy (`dist/barba.umd.js`), sourceMappingURL stripped; sets `window.barba`; page-transition entrance/choreography on hardware-lab.html |
| gsap.min.js | gsap@3.15.0 | UMD dist (`dist/gsap.min.js`), sourcemap stripped; sets `window.gsap` |
| SplitText.min.js | gsap@3.15.0/SplitText | UMD plugin (`dist/SplitText.min.js`), sourcemap stripped; free since GSAP 3.13; registers into `window.gsap`; used by the SplitText hero/text component |
| ScrollTrigger.min.js | gsap@3.15.0/ScrollTrigger | UMD plugin (`dist/ScrollTrigger.min.js`), sourcemap stripped; powers the dashboard scroll reveals |

How they were produced: `https://esm.sh/<pkg>?bundle&external=…`
(per-file externals above), then `sourceMappingURL` comment lines stripped
(else DevTools spams CSP-blocked `.map` fetches), then esm.sh-absolute
`/node/*.mjs` imports rewritten to relative `./` until import closure.

To upgrade a package: re-download with the same `?bundle&external=` flags,
strip `sourceMappingURL`, re-verify with the Playwright harness
(`/tmp/hw-test.js` pattern: load page, click all tabs, assert 0 errors).
Never let `@react-three/fiber` resolve past v8 while React is v18.
