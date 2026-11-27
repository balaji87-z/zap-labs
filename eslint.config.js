// Flat ESLint config. Scope: OUR code only — the server, the browser client, and the
// Node tooling scripts. The per-lab apps under labs/<id>/ are vendored mini-apps (each
// with its own bundled node_modules and style) and are intentionally NOT linted here.
//
// Intent: catch real bugs (undefined vars, unreachable code, duplicate keys, bad
// regex/promise patterns), not enforce cosmetic style — there's no Prettier here.
const js = require('@eslint/js');
const globals = require('globals');

module.exports = [
  {
    // Vendored / generated / binary trees — never lint these.
    ignores: [
      'node_modules/**',
      '.agents/**', // installed agent skills (third-party, own repos) — not our code
      '.claude/**', // Claude Code skill scripts — not this project's source
      'labs/*/**', // per-lab vendored apps (labs/*.mjs tooling at the top level IS linted)
      'attacker/*/**', // vendored console assets; attacker/*.mjs tooling stays linted
      'vendor/**', // third-party libs (Three.js, GSAP, Lenis, Supabase) — not our code
      'studio/site/vendor/**', // third-party runtime copies (gsap, lenis, barba…)
      'studio/app/dist/**', // committed Vite build output (generated)
      'models/**',
      'videos/**',
      'supabase/**',
      'css/**',
      '**/*.min.js',
    ],
  },
  js.configs.recommended,
  {
    // Node CommonJS: the server and its tests, and the Studio's probe relay.
    files: ['server/**/*.js', '*.js', 'studio/probe/**/*.js'],
    languageOptions: { sourceType: 'commonjs', ecmaVersion: 2023, globals: { ...globals.node } },
  },
  {
    // Verification harnesses: plain Node scripts that ALSO evaluate code in a
    // real browser via Playwright — window/document exist there, node ones don't.
    files: ['scripts/*.js', 'scripts/*.cjs'],
    languageOptions: { sourceType: 'commonjs', ecmaVersion: 2023, globals: { ...globals.node, ...globals.browser } },
  },
  {
    // Browser client (ES modules). CDN libraries are loaded as <script> globals.
    files: ['js/**/*.js'],
    languageOptions: {
      sourceType: 'module',
      ecmaVersion: 2023,
      globals: {
        ...globals.browser,
        ...globals.node, // js/*.test.js run under node:test
        THREE: 'readonly',
        gsap: 'readonly',
        ScrollTrigger: 'readonly',
        Lenis: 'readonly',
        supabase: 'readonly',
      },
    },
  },
  {
    // Studio site (no-build static HTML + ES modules, served on the studio host).
    files: ['studio/site/**/*.js'],
    languageOptions: {
      sourceType: 'module',
      ecmaVersion: 2023,
      globals: { ...globals.browser, gsap: 'readonly' },
    },
  },
  {
    // Node ES-module tooling (build/sync/smoke helpers).
    files: ['**/*.mjs'],
    languageOptions: { sourceType: 'module', ecmaVersion: 2023, globals: { ...globals.node } },
  },
  {
    rules: {
      // An unused parameter is fine when it documents shape (e.g. Express (req, res)),
      // as is a leading-underscore throwaway; an unused *local variable* is still an error.
      'no-unused-vars': ['error', { args: 'none', caughtErrors: 'none', varsIgnorePattern: '^_' }],
      // Empty catch is a deliberate pattern here (best-effort cleanup); allow it.
      'no-empty': ['error', { allowEmptyCatch: true }],
    },
  },
  {
    // three-bg.js is the decorative WebGL background. It carries a deliberate toolkit of
    // geometry samplers + material factories, not all of which are wired into the current
    // scene — that's authoring scaffolding, not accidental dead code, so don't flag it.
    // (Must come AFTER the global rules block so it wins — flat config: last match applies.)
    files: ['js/three-bg.js'],
    rules: { 'no-unused-vars': 'off' },
  },
];
