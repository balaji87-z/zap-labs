import * as THREE from 'three';
import { gameBus } from './game-events.js';

// Race a dynamic import against a timeout so a slow CDN never blocks first paint.
const IMPORT_TIMEOUT_MS = 3000;
function importWithTimeout(specifier) {
  return Promise.race([
    import(specifier),
    new Promise((_, reject) => setTimeout(() => reject(new Error(`import timeout: ${specifier}`)), IMPORT_TIMEOUT_MS)),
  ]);
}

// "Abyss" background + scroll-driven 3D rail system.
// Layers: nebula glow plane (far), starfields, wireframe data shards,
// deep-blue grid horizon under exponential fog, then the rail system
// on top: CatmullRomCurve3 path, 4 module waypoints, gamification
// objects, and set dressing (debris, floor grid, parallax silhouettes).
//
// The camera is placed along the rail curve by scroll progress (t),
// with mouse look-around layered on top. One render loop drives
// everything — background, rail, gamification, and FPS tracking.

const FLOOR_Y = -12;

// ── Named constants (no magic numbers) ──
const MOUSE_YAW_LIMIT = 0.15;
const MOUSE_PITCH_LIMIT = 0.08;
const FOG_DENSITY = 0.006;
const WAYPOINT_FOCUS_RADIUS = 0.08;
const EMISSIVE_BASE = 0.7;
const EMISSIVE_ACTIVE = 1.9;

// ── Bloom postprocessing (scene-forward luminous glow) ──
const BLOOM_STRENGTH = 0.72;  // overall glow intensity
const BLOOM_RADIUS = 0.5;     // glow spread
const BLOOM_THRESHOLD = 0.12; // luminance above which pixels bloom (keeps object form)
const DEBRIS_COUNT = 40;
const FLOOR_GRID_SIZE = 300;
const FLOOR_GRID_DIVISIONS = 40;
const CAMERA_FOV = 60;
const CAMERA_NEAR = 0.1;
const CAMERA_FAR = 600;

// ── Rail camera / scroll ──
const SCROLL_DAMPING = 0.05;          // how fast currentT chases scrollT (the dolly ease)
// Hard cap on how far the camera may travel along the rail per frame. On pages
// with little content maxScroll is tiny, so a small wheel tick maps to a huge
// jump in t; this clamp guarantees the flythrough always glides at a readable
// pace no matter how short the page is (≈1.4s minimum for a full traverse @60fps).
const MAX_T_SPEED = 0.012;
const SCROLL_ACTIVE_SPEED = 0.0006;   // |Δt|/frame above which we count as "actively scrolling"
const ACTIVITY_DAMPING = 0.08;        // ease for the 0..1 scroll-activity signal

// ── Atmosphere recede-while-scrolling ──
const FOG_REST = FOG_DENSITY;         // 0.006 — background fully present at rest
const FOG_ACTIVE = 0.011;             // denser fog while scrolling → background recedes, foreground gets a clear stage
const BG_DIM_ACTIVE = 0.45;           // opacity multiplier applied to nebula/stars while scrolling
const STAR_SPIN_REST = 0.00035;       // star-field yaw at rest
const STAR_SPIN_ACTIVE_FACTOR = 0.3;  // fraction of rest spin retained while scrolling (slower)

// ── Per-page camera poses (for non-rail pages) ──
const PAGE_POSES = [
  { x: 0, y: 0, z: 60, rx: 0, ry: 0 },
  { x: 0, y: 0, z: 42, rx: 0, ry: 0.12 },
  { x: 0, y: 0, z: 60, rx: 0, ry: -0.15 },
  { x: 0, y: 4, z: 75, rx: 0.1, ry: 0 },
];

// ── Rail control points (one per module cluster, spread through space) ──
const RAIL_POINTS = [
  new THREE.Vector3(0, 0, 60),
  new THREE.Vector3(-20, 3, 30),
  new THREE.Vector3(15, -2, 0),
  new THREE.Vector3(-12, 4, -30),
  new THREE.Vector3(0, 0, -60),
];

// ── Waypoint positions (on the curve at t = 0.15, 0.38, 0.62, 0.85) ──
const WAYPOINT_T = [0.15, 0.38, 0.62, 0.85];
const WAYPOINT_OFFSET = [
  new THREE.Vector3(8, 0, 0),
  new THREE.Vector3(-10, 2, 0),
  new THREE.Vector3(8, -1, 0),
  new THREE.Vector3(-8, 1, 0),
];

// ── Module definitions ──
const MODULES = [
  { id: 'recon', name: 'Recon', color: 0x44ff82 },
  { id: 'injection', name: 'Injection', color: 0x3ec9ff },
  { id: 'auth', name: 'Auth', color: 0xffaa00 },
  { id: 'client_side', name: 'Client-Side', color: 0xff4466 },
];

// ── Gamification colors ──
const XP_COLOR = 0x44ff82;
const STREAK_COOL = 0x4488ff;
const STREAK_HOT = 0xffffff;

// ── Gamification data-driven behaviour (Phase 2) ──
const STREAK_TARGET = 7;              // streak length that reaches full "hot white"
const GAM_EASE = 0.05;                // ease for xp fill / streak temperature toward target
const BADGE_ORDER = ['script_kiddie', 'hacker', 'elite', 'master']; // medallion index order
// Rank → material tier (lower rank number = better). Progression reads as a
// material upgrade rather than an icon swap (matte → polished → brushed → holo).
const RANK_TIERS = [
  { max: 1,        name: 'holo',     color: 0x2a3550, emissive: 0x66ccff, emissiveIntensity: 0.6,  metalness: 1.0, roughness: 0.15, iridescent: true },
  { max: 3,        name: 'brushed',  color: 0xaab2bd, emissive: 0x556673, emissiveIntensity: 0.3,  metalness: 0.95, roughness: 0.3,  iridescent: false },
  { max: 10,       name: 'polished', color: 0x556072, emissive: 0x334455, emissiveIntensity: 0.25, metalness: 0.7,  roughness: 0.5,  iridescent: false },
  { max: Infinity, name: 'matte',    color: 0x222228, emissive: 0x333333, emissiveIntensity: 0.15, metalness: 0.3,  roughness: 0.8,  iridescent: false },
];
// Celebration bursts + level-up choreography
const BURST_GRAVITY = -9;
const BURST_DRAG = 0.94;
const LEVELUP_CHARGE_MS = 260;        // build-up before the release flash
const LEVELUP_RELEASE_MS = 500;       // release/settle window
const FOV_PUNCH_DEG = 8;              // camera FOV dip amount on release
const FOV_PUNCH_DECAY = 0.9;          // per-frame decay of the punch

// ── Texture generators (unchanged from original) ──
function glowTexture(inner, outer) {
  const size = 64;
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const ctx = c.getContext('2d');
  const g = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  g.addColorStop(0, inner);
  g.addColorStop(0.4, outer);
  g.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  return new THREE.CanvasTexture(c);
}

function nebulaTexture() {
  const w = 512, h = 256;
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, w, h);
  let g = ctx.createRadialGradient(w * 0.3, h * 0.6, 0, w * 0.3, h * 0.6, w * 0.42);
  g.addColorStop(0, 'rgba(58, 34, 120, 0.55)');
  g.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h);
  g = ctx.createRadialGradient(w * 0.72, h * 0.45, 0, w * 0.72, h * 0.45, w * 0.38);
  g.addColorStop(0, 'rgba(12, 74, 96, 0.5)');
  g.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h);
  return new THREE.CanvasTexture(c);
}

// ── Emissive material factory ──
function waypointMaterial(color) {
  return new THREE.MeshStandardMaterial({
    color: 0x111118,
    emissive: color,
    emissiveIntensity: EMISSIVE_BASE,
    metalness: 0.7,
    roughness: 0.3,
    wireframe: false,
  });
}

function edgeMaterial(color) {
  return new THREE.LineBasicMaterial({
    color,
    transparent: true,
    opacity: 0.5,
  });
}

// ── ASCII glyph swarm ─────────────────────────────────────────────────────
// Waypoint objects are built FROM code: each is a THREE.Points cloud whose
// particles are ASCII characters sampled to trace the object's shape, tinted
// per module and flickering like Matrix rain.

const GLYPHS = '01$#%&*<>=/{}!?';

// Real 3D models served locally by the Express app (no runtime CDN dependency).
// Loaded lazily and assigned to waypoints in order (cycled if fewer than the
// waypoint count). ASCII glyph clouds render first and remain as the fallback.
// Add more entries here (drop the .glb in /models) to give each waypoint its
// own object — they auto-map by index.
const WAYPOINT_MODEL_URLS = [
  '/models/mech.glb',         // Recon      — Pixabay Military Mech (sci-fi)
  '/models/target.glb',       // Injection  — Pixabay archery target
  '/models/skull.glb',        // Auth       — Pixabay Dark Fantasy skull
  '/models/voodoo.glb',       // Client-Side — Pixabay voodoo doll
];

// Decorative "destination" model at the very end of the rail (past the last
// waypoint, which was previously empty space). Swap /models/end.glb to change it.
const END_MODEL_URL = '/models/end.glb';

// Bake all glyphs into one single-row atlas texture; the shader picks a cell
// per point (aGlyph attribute) so every particle shows a different character.
function glyphAtlas() {
  const n = GLYPHS.length;
  const cell = 64;
  const c = document.createElement('canvas');
  c.width = cell * n; c.height = cell;
  const ctx = c.getContext('2d');
  ctx.clearRect(0, 0, c.width, c.height);
  ctx.font = `bold ${Math.floor(cell * 0.8)}px 'JetBrains Mono', monospace`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#ffffff';
  for (let i = 0; i < n; i++) ctx.fillText(GLYPHS[i], i * cell + cell / 2, cell / 2 + 2);
  const tex = new THREE.CanvasTexture(c);
  tex.minFilter = THREE.LinearFilter;
  return { tex, count: n };
}

function glyphMaterial(atlas, colorHex) {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    uniforms: {
      uTex: { value: atlas.tex },
      uCount: { value: atlas.count },
      uColor: { value: new THREE.Color(colorHex) },
      uTime: { value: 0 },
      uScale: { value: 360 },
    },
    vertexShader: `
      attribute float aGlyph;
      attribute float aFlick;
      varying float vGlyph;
      varying float vFlick;
      uniform float uScale;
      void main() {
        vGlyph = aGlyph; vFlick = aFlick;
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        gl_PointSize = clamp(uScale / -mv.z, 8.0, 68.0);
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: `
      uniform sampler2D uTex;
      uniform float uCount;
      uniform vec3 uColor;
      uniform float uTime;
      varying float vGlyph;
      varying float vFlick;
      void main() {
        vec2 uv = gl_PointCoord;
        uv.x = (uv.x + vGlyph) / uCount;
        vec4 tx = texture2D(uTex, uv);
        if (tx.a < 0.15) discard;
        // Matrix flicker: each glyph pulses on its own phase.
        float fl = 0.45 + 0.55 * (0.5 + 0.5 * sin(uTime * 2.5 + vFlick * 40.0));
        gl_FragColor = vec4(uColor * fl, tx.a * fl);
      }
    `,
  });
}

// ── Shape samplers: push N points onto a primitive's surface into `arr`. ──
function sampleSphere(arr, cx, cy, cz, rx, ry, rz, n) {
  for (let i = 0; i < n; i++) {
    const theta = 2 * Math.PI * Math.random();
    const phi = Math.acos(2 * Math.random() - 1);
    arr.push(cx + rx * Math.sin(phi) * Math.cos(theta),
             cy + ry * Math.cos(phi),
             cz + rz * Math.sin(phi) * Math.sin(theta));
  }
}
function sampleBox(arr, cx, cy, cz, w, h, d, n) {
  for (let i = 0; i < n; i++) {
    arr.push(cx + (Math.random() - 0.5) * w,
             cy + (Math.random() - 0.5) * h,
             cz + (Math.random() - 0.5) * d);
  }
}
function sampleArc(arr, cx, cy, cz, R, a0, a1, n) {
  for (let i = 0; i < n; i++) {
    const a = a0 + (a1 - a0) * Math.random();
    arr.push(cx + Math.cos(a) * R, cy + Math.sin(a) * R, cz);
  }
}
function sampleLine(arr, x1, y1, z1, x2, y2, z2, n) {
  for (let i = 0; i < n; i++) {
    const t = Math.random();
    arr.push(x1 + (x2 - x1) * t, y1 + (y2 - y1) * t, z1 + (z2 - z1) * t);
  }
}
function samplePlane(arr, cx, cy, cz, w, h, cols, rows) {
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      arr.push(cx - w / 2 + (w * c) / (cols - 1),
               cy + h / 2 - (h * r) / (rows - 1), cz);
    }
  }
}

// ── ASCII-art masks: each object is drawn as a front-facing character grid,
// so the glyph swarm reads as an actual recognizable icon (not a fuzzy blob).
// '#' = place a glyph; ' ' = empty. All rows in a mask are equal length. ──
const WAYPOINT_ART = [
  // 0 · Recon — satellite dish + signal waves (surveillance)
  [
    '         # ',
    '       #   ',
    '   ####  # ',
    '  ###### # ',
    ' ######## #',
    '  ######   ',
    '   ####    ',
    '    ##     ',
    '    ##     ',
    '   ####    ',
  ],
  // 1 · Injection — terminal / monitor with code lines + stand
  [
    '#############',
    '#           #',
    '#  ## ###   #',
    '#  ##### ## #',
    '#  ## ##### #',
    '#  #        #',
    '#           #',
    '#############',
    '     ###     ',
    '    #####    ',
  ],
  // 2 · Auth — padlock with keyhole gap
  [
    '   #####   ',
    '  ##   ##  ',
    '  #     #  ',
    '  #     #  ',
    ' ######### ',
    ' ######### ',
    ' #### #### ',
    ' ###   ### ',
    ' #### #### ',
    ' ######### ',
    ' ######### ',
  ],
  // 3 · Client-Side — skull (eye/nose/teeth gaps read as features)
  [
    '   #####   ',
    '  #######  ',
    ' ######### ',
    ' ## ### ## ',
    ' ## ### ## ',
    ' ######### ',
    ' ######### ',
    '  ## # ##  ',
    '  # # # #  ',
    '   #   #   ',
  ],
];

// Convert an ASCII-art mask into 3D glyph points centered on origin, facing +z
// with a little depth jitter so it has volume when it sways.
function maskToPoints(arr, mask, cell, zJit) {
  const rows = mask.length;
  const cols = mask[0].length;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      if (mask[r][c] !== ' ') {
        arr.push((c - (cols - 1) / 2) * cell,
                 ((rows - 1) / 2 - r) * cell,
                 (Math.random() - 0.5) * zJit);
      }
    }
  }
}

export class DeckScene {
  constructor(canvasId = 'bgCanvas') {
    const canvas = document.getElementById(canvasId);
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: false });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.renderer.setClearColor(0x020308, 1);

    this.scene = new THREE.Scene();
    this.scene.fog = new THREE.FogExp2(0x020308, FOG_DENSITY);

    // Ambient + directional so waypoints aren't invisible in the void
    this.scene.add(new THREE.AmbientLight(0x222244, 0.6));
    const dirLight = new THREE.DirectionalLight(0x4488ff, 0.3);
    dirLight.position.set(10, 20, 30);
    this.scene.add(dirLight);

    this.camera = new THREE.PerspectiveCamera(CAMERA_FOV, window.innerWidth / window.innerHeight, CAMERA_NEAR, CAMERA_FAR);
    this.pose = { ...PAGE_POSES[0] };
    this.camera.position.set(this.pose.x, this.pose.y, this.pose.z);

    // Rail state
    this.railCurve = new THREE.CatmullRomCurve3(RAIL_POINTS, false, 'catmullrom', 0.5);
    this.scrollT = 0;      // target, written by SPA from window scroll position
    this.currentT = 0;     // damped, drives the camera (the dolly ease)
    this.lastScrollT = 0;
    this.scrollActivity = 0; // 0 at rest → 1 while scrolling; drives fog/atmosphere recede
    this.mouseYaw = 0;
    this.mousePitch = 0;
    this.activeWaypoint = null;
    this.waypoints = [];
    this.gamification = {};
    this._railPoint = new THREE.Vector3();   // reused each frame (no per-frame alloc churn)
    this._lookTarget = new THREE.Vector3();
    this._tangent = new THREE.Vector3();

    // Gamification data + eased visual state (driven by setGamificationState / gameBus)
    this.gamState = { xpPct: 0, level: 1, rank: 25, streak: 0, earnedCount: 0 };
    this.gamVisual = { xpFill: 0, streakMix: 0 };
    this.levelUp = null;      // active charge-release choreography
    this.fovPunch = 0;        // transient FOV dip, 0..1
    this.bursts = [];         // active in-scene 3D particle bursts
    this._coolColor = new THREE.Color(STREAK_COOL);
    this._hotColor = new THREE.Color(STREAK_HOT);
    this._worldPos = new THREE.Vector3();

    // ASCII glyph swarm: one shared atlas texture; each waypoint's cloud
    // material is collected here so the render loop can advance its flicker.
    this.glyphAtlas = glyphAtlas();
    this.glyphMats = [];

    // Build scene layers
    this.buildNebula();
    this.buildStars();
    this.buildShards();
    this.buildFloor();
    this.buildRail();
    this.buildWaypoints();
    this.buildGamification();
    this.buildDebris();
    this.buildParallaxSilhouettes();

    // Swap glyph placeholders for the real 3D model once it loads (non-blocking).
    // Deferred past first paint: placeholders carry the scene, so model
    // fetch + parse never competes with initial render on the main thread.
    // (Decorative destination at the rail's end.)
    const loadModelsIdle = () => { this.loadWaypointModels(); this.loadEndModel(); };
    if (typeof requestIdleCallback === 'function') requestIdleCallback(loadModelsIdle, { timeout: 4000 });
    else setTimeout(loadModelsIdle, 1500);

    // HUD callback and deck reference (set by app-spa.js)
    this.onWaypointChange = null;
    this.deck = null;

    // Gamification milestone events from gamification.js (via game-events bus)
    this._onLevelUp = (e) => this.triggerLevelUp(e.detail?.level);
    this._onBadgeUnlock = (e) => this.triggerBadgeUnlock(e.detail?.ids || []);
    gameBus.addEventListener('level:up', this._onLevelUp);
    gameBus.addEventListener('badge:unlock', this._onBadgeUnlock);

    this.composer = null;   // set by setupBloom() when postprocessing loads
    this.bloom = null;
    this.running = false;
    this.fps = { frames: 0, last: performance.now(), slowSeconds: 0, degraded: false };

    // Scroll → camera position is fed via setScrollT() by the SPA (window scroll),
    // and mouse look-around comes from SceneCamera. DeckScene registers no
    // wheel/mousemove of its own, so normal DOM scrolling is never intercepted.
    // The visibility listener lives for the whole instance (registered once
    // here, removed in dispose) — stop() must NOT remove it, or a
    // minimize/restore cycle can never wake the scene back up.
    this._resumeAfterHide = false;
    this.onVisibility = () => {
      if (document.hidden) {
        this._resumeAfterHide = this.running;
        this.stop();
      } else if (this._resumeAfterHide) {
        this._resumeAfterHide = false;
        this.start();
      }
    };
    document.addEventListener('visibilitychange', this.onVisibility);
    this.onResize = () => {
      clearTimeout(this.resizeTimer);
      this.resizeTimer = setTimeout(() => {
        this.camera.aspect = window.innerWidth / window.innerHeight;
        this.camera.updateProjectionMatrix();
        this.renderer.setSize(window.innerWidth, window.innerHeight);
        this.composer?.setSize(window.innerWidth, window.innerHeight);
      }, 150);
    };
  }

  // Resilient bloom: dynamically import the postprocessing addons and build a
  // composer. If the addon CDN is unavailable the scene still renders directly
  // (never throws), so bloom is a pure enhancement, not a hard dependency.
  // Awaited by the SPA before start() so the first frame already glows.
  async setupBloom() {
    try {
      const [{ EffectComposer }, { RenderPass }, { UnrealBloomPass }] = await Promise.all([
        importWithTimeout('three/addons/postprocessing/EffectComposer.js'),
        importWithTimeout('three/addons/postprocessing/RenderPass.js'),
        importWithTimeout('three/addons/postprocessing/UnrealBloomPass.js'),
      ]);
      const size = new THREE.Vector2(window.innerWidth, window.innerHeight);
      const composer = new EffectComposer(this.renderer);
      composer.addPass(new RenderPass(this.scene, this.camera));
      this.bloom = new UnrealBloomPass(size, BLOOM_STRENGTH, BLOOM_RADIUS, BLOOM_THRESHOLD);
      composer.addPass(this.bloom);
      this.composer = composer;
      if (composer.setPixelRatio) composer.setPixelRatio(Math.min(window.devicePixelRatio, 1) * 0.5);
      // Quality gate: skip the fullscreen bloom pass where it can't be
      // appreciated or costs too much — direct render looks identical there.
      this.bloomOK = !window.matchMedia('(prefers-reduced-motion: reduce)').matches
        && !window.matchMedia('(prefers-reduced-transparency: reduce)').matches
        && Math.min(window.innerWidth, window.innerHeight) >= 500
        && !(navigator.connection && navigator.connection.saveData);
    } catch (e) {
      console.warn('DeckScene: bloom unavailable, rendering without postprocessing', e);
      this.composer = null;
    }
  }

  // Resilient model loading: swap the ASCII-glyph placeholders for a real PBR
  // 3D model once it loads. Fire-and-forget — the glyph clouds already render,
  // so a load/CDN/parse failure just keeps them (never throws). Lazy so the
  // first paint isn't blocked by the ~3.7MB asset.
  async loadWaypointModels() {
    try {
      // Image-based lighting: PBR metals render near-black without an
      // environment to reflect, which is why the model looked dark. A neutral
      // studio env (PMREM) lights every PBR surface properly and brightly.
      try {
        const { RoomEnvironment } = await importWithTimeout('three/addons/environments/RoomEnvironment.js');
        const pmrem = new THREE.PMREMGenerator(this.renderer);
        this.scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
        pmrem.dispose();
      } catch (e) {
        console.warn('[bg] environment map unavailable (model may look dim)', e);
      }

      const { GLTFLoader } = await importWithTimeout('three/addons/loaders/GLTFLoader.js');
      const { DRACOLoader } = await importWithTimeout('three/addons/loaders/DRACOLoader.js');
      // SkeletonUtils.clone correctly duplicates rigged/skinned models (e.g.
      // RobotExpressive); a plain .clone() would break their skeleton binding.
      const { clone: cloneModel } = await importWithTimeout('three/addons/utils/SkeletonUtils.js');
      const dracoLoader = new DRACOLoader();
      dracoLoader.setDecoderPath('./vendor/three/examples/jsm/libs/draco/');
      const loader = new GLTFLoader();
      loader.setDRACOLoader(dracoLoader);

      // Load each distinct model once (settled, so one bad file doesn't sink
      // the rest), then normalize its footprint to a consistent on-screen size.
      const loaded = await Promise.all(WAYPOINT_MODEL_URLS.map(async (url) => {
        try {
          const gltf = await loader.loadAsync(url);
          const root = gltf.scene;
          // Moderate lighting: environment reflections make the PBR materials
          // readable without over-brightening. (Kept subtle — these models
          // already carry their own textures/emissive.)
          root.traverse((o) => {
            if (o.isMesh && o.material) {
              const m = o.material;
              m.envMapIntensity = 0.7;
              if (m.emissiveIntensity) m.emissiveIntensity = Math.min(m.emissiveIntensity, 0.25);
              m.needsUpdate = true;
            }
          });
          // Auto-fit: scale so the model's largest dimension is ~2.6 units and
          // recenter it, since source models vary wildly in units/origin.
          const box = new THREE.Box3().setFromObject(root);
          const size = box.getSize(new THREE.Vector3());
          const center = box.getCenter(new THREE.Vector3());
          const maxDim = Math.max(size.x, size.y, size.z) || 1;
          const fit = 2.6 / maxDim;
          root.position.sub(center.multiplyScalar(fit));
          root.scale.setScalar(fit);
          const wrap = new THREE.Group(); // wrap so we can spin without fighting the fit transform
          wrap.add(root);
          return wrap;
        } catch (err) {
          console.warn('[bg] model failed to load:', url, err);
          return null;
        }
      }));

      const models = loaded.filter(Boolean);
      if (!models.length) throw new Error('no models loaded');

      for (let i = 0; i < this.waypoints.length; i++) {
        const wp = this.waypoints[i];
        const model = cloneModel(models[i % models.length]); // cycle if fewer than waypoints
        // Natural PBR materials kept intact — the waypoint's coloured point
        // light + ring tint it per module; bloom lights emissive detail.
        model.rotation.y = (i / this.waypoints.length) * Math.PI * 2;
        model.userData.spin = { y: 0.004 };
        // Materialize: scale up from nothing so the swap-in from the glyph
        // placeholder reads as the object assembling, not a hard pop.
        model.scale.setScalar(0.001);
        model.userData.materialize = { start: performance.now(), dur: 600 };

        // Retire the glyph-cloud placeholder for this waypoint.
        const cloud = wp.userData.mesh;
        if (cloud) {
          wp.remove(cloud);
          cloud.geometry?.dispose();
          cloud.material?.dispose();
        }
        wp.add(model);
        wp.userData.mesh = model;
      }
      this.glyphMats = []; // clouds gone → nothing left to flicker
      console.info(`[bg] ${models.length} waypoint 3D model(s) loaded (real PBR objects)`);
    } catch (e) {
      console.warn('[bg] GLB model load failed — keeping ASCII glyph objects', e);
    }
  }

  // Decorative model at the end of the rail so the final stretch (past the last
  // waypoint) is no longer empty — a "destination" the flythrough arrives at.
  async loadEndModel() {
    try {
      const { GLTFLoader } = await importWithTimeout('three/addons/loaders/GLTFLoader.js');
      const { DRACOLoader } = await importWithTimeout('three/addons/loaders/DRACOLoader.js');
      const dracoLoader = new DRACOLoader();
      dracoLoader.setDecoderPath('./vendor/three/examples/jsm/libs/draco/');
      const loader = new GLTFLoader();
      loader.setDRACOLoader(dracoLoader);
      const gltf = await loader.loadAsync(END_MODEL_URL);
      const root = gltf.scene;
      root.traverse((o) => {
        if (o.isMesh && o.material) {
          const m = o.material;
          m.envMapIntensity = 0.7;
          if (m.emissiveIntensity) m.emissiveIntensity = Math.min(m.emissiveIntensity, 0.25);
          m.needsUpdate = true;
        }
      });
      // Fit a touch larger than waypoints (it's a finale) and recenter.
      const box = new THREE.Box3().setFromObject(root);
      const size = box.getSize(new THREE.Vector3());
      const center = box.getCenter(new THREE.Vector3());
      const fit = 4 / (Math.max(size.x, size.y, size.z) || 1);
      root.position.sub(center.multiplyScalar(fit));
      root.scale.setScalar(fit);

      const wrap = new THREE.Group();
      wrap.add(root);
      // Sit it ahead of the rail's end point so the camera arrives facing it.
      const endPt = this.railCurve.getPointAt(1);
      const tan = this.railCurve.getTangentAt(1);
      wrap.position.copy(endPt).add(tan.multiplyScalar(13));
      wrap.position.y += 1;

      const light = new THREE.PointLight(0x9a7bff, 1.4, 46);
      light.position.set(0, 4, 6);
      wrap.add(light);

      wrap.scale.setScalar(0.001);
      wrap.userData.materialize = { start: performance.now(), dur: 700 };
      this.endModel = wrap;
      this.scene.add(wrap);
      console.info('[bg] end-of-rail destination model loaded');
    } catch (e) {
      console.warn('[bg] end model failed to load (rail end stays empty)', e);
    }
  }

  // ── Background layers ──

  buildNebula() {
    const mat = new THREE.MeshBasicMaterial({
      map: nebulaTexture(),
      transparent: true,
      opacity: 0.85,
      depthWrite: false,
      fog: false,
    });
    this.nebula = new THREE.Mesh(new THREE.PlaneGeometry(900, 450), mat);
    this.nebula.position.set(0, 30, -260);
    this.nebulaBaseOpacity = mat.opacity;
    this.scene.add(this.nebula);
  }

  buildStars() {
    this.starGroup = new THREE.Group();
    const layers = [
      { count: 900, color: 0x6aa8ff, size: 1.6, opacity: 0.4, tex: glowTexture('rgba(190,220,255,1)', 'rgba(106,168,255,0.5)') },
      { count: 500, color: 0x9a7bff, size: 2.2, opacity: 0.3, tex: glowTexture('rgba(220,205,255,1)', 'rgba(154,123,255,0.5)') },
    ];
    for (const l of layers) {
      const positions = new Float32Array(l.count * 3);
      for (let i = 0; i < l.count; i++) {
        positions[i * 3] = (Math.random() - 0.5) * 500;
        positions[i * 3 + 1] = (Math.random() - 0.5) * 260;
        positions[i * 3 + 2] = -20 - Math.random() * 220;
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
      const mat = new THREE.PointsMaterial({
        size: l.size,
        map: l.tex,
        color: l.color,
        transparent: true,
        opacity: l.opacity,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        sizeAttenuation: true,
      });
      mat.userData.baseOpacity = mat.opacity;
      this.starGroup.add(new THREE.Points(geo, mat));
    }
    this.scene.add(this.starGroup);
  }

  buildShards() {
    this.shards = new THREE.Group();
    const mat = new THREE.LineBasicMaterial({ color: 0x7a5cff, transparent: true, opacity: 0.34 });
    const matAlt = new THREE.LineBasicMaterial({ color: 0x2f86b3, transparent: true, opacity: 0.3 });
    for (let i = 0; i < 12; i++) {
      const r = 3 + Math.random() * 7;
      const geo = new THREE.EdgesGeometry(new THREE.OctahedronGeometry(r));
      const shard = new THREE.LineSegments(geo, i % 2 ? mat : matAlt);
      shard.position.set(
        (Math.random() - 0.5) * 260,
        (Math.random() - 0.5) * 130,
        -30 - Math.random() * 160
      );
      shard.rotation.set(Math.random() * Math.PI, Math.random() * Math.PI, 0);
      shard.userData.spin = {
        x: (Math.random() - 0.5) * 0.004,
        y: (Math.random() - 0.5) * 0.004,
      };
      this.shards.add(shard);
    }
    this.scene.add(this.shards);
  }

  buildFloor() {
    this.grid = new THREE.GridHelper(FLOOR_GRID_SIZE, FLOOR_GRID_DIVISIONS, 0x2a6faa, 0x0d3050);
    this.grid.position.y = FLOOR_Y;
    this.scene.add(this.grid);
  }

  // ── Rail system ──

  buildRail() {
    // Visual rail line (thin tube along the curve)
    const points = this.railCurve.getPoints(100);
    const railGeo = new THREE.BufferGeometry().setFromPoints(points);
    const railMat = new THREE.LineBasicMaterial({
      color: 0x44ff82,
      transparent: true,
      opacity: 0.2,
    });
    this.railLine = new THREE.Line(railGeo, railMat);
    this.scene.add(this.railLine);
  }

  // ── Waypoint meshes ──

  buildWaypoints() {
    this.waypointGroup = new THREE.Group();

    for (let i = 0; i < MODULES.length; i++) {
      const mod = MODULES[i];
      const t = WAYPOINT_T[i];
      const point = this.railCurve.getPointAt(t);
      const offset = WAYPOINT_OFFSET[i];
      const pos = point.clone().add(offset);

      const group = new THREE.Group();
      group.position.copy(pos);
      group.scale.setScalar(1.7); // scene-forward: waypoints read as large luminous landmarks
      group.userData = { module: mod, t, index: i };

      // Core spark: a small translucent center point (a focus indicator only —
      // kept tiny so the ASCII glyph swarm reads as the object, not a solid ball).
      const coreMat = new THREE.MeshBasicMaterial({ color: mod.color, transparent: true, opacity: 0.4 });
      const core = new THREE.Mesh(new THREE.SphereGeometry(0.09, 10, 10), coreMat);
      core.position.y = 0;
      group.add(core);
      group.userData.core = core;
      group.userData.coreMat = coreMat;

      // Module-specific silhouette
      const mesh = this.createWaypointMesh(i, mod.color);
      group.add(mesh);
      group.userData.mesh = mesh;

      // Pedestal: a glowing platform disc + solid rim + a slowly rotating rune
      // ring, in the module colour. Gives every model — however varied — the
      // same "artifact on display" framing, so the set reads as curated.
      const pedestal = new THREE.Group();
      pedestal.position.y = -1.5;

      const discMat = new THREE.MeshBasicMaterial({
        color: mod.color, transparent: true, opacity: 0.12, side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending, depthWrite: false,
      });
      const disc = new THREE.Mesh(new THREE.CircleGeometry(2.2, 40), discMat);
      disc.rotation.x = -Math.PI / 2;
      pedestal.add(disc);

      const ringMat = new THREE.MeshBasicMaterial({
        color: mod.color, transparent: true, opacity: 0.5, side: THREE.DoubleSide,
      });
      const rim = new THREE.Mesh(new THREE.TorusGeometry(2.2, 0.03, 8, 48), ringMat);
      rim.rotation.x = -Math.PI / 2;
      pedestal.add(rim);

      const runeMat = new THREE.MeshBasicMaterial({
        color: mod.color, transparent: true, opacity: 0.3, side: THREE.DoubleSide,
      });
      const rune = new THREE.Mesh(new THREE.RingGeometry(1.7, 1.85, 40, 1, 0, Math.PI * 1.4), runeMat);
      rune.rotation.x = -Math.PI / 2;
      pedestal.add(rune);

      group.add(pedestal);
      group.userData.rune = rune;
      group.userData.ringMat = ringMat; // focus animation brightens the rim

      // Point light for local illumination
      const light = new THREE.PointLight(mod.color, 1.2, 30);
      light.position.y = 1;
      group.add(light);
      group.userData.light = light;

      this.waypoints.push(group);
      this.waypointGroup.add(group);
    }

    this.scene.add(this.waypointGroup);
  }

  // Each waypoint object is an ASCII glyph swarm sampled into the module's
  // shape. Returns a front-facing THREE.Points cloud that gently sways (a full
  // spin would turn the flat ASCII-art edge-on and hide it).
  createWaypointMesh(index, color) {
    const pts = []; // flat [x,y,z, x,y,z, …]
    maskToPoints(pts, WAYPOINT_ART[index] || WAYPOINT_ART[0], 0.26, 0.3);

    const count = pts.length / 3;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pts), 3));
    const glyphs = new Float32Array(count);
    const flick = new Float32Array(count);
    for (let i = 0; i < count; i++) {
      glyphs[i] = Math.floor(Math.random() * this.glyphAtlas.count);
      flick[i] = Math.random();
    }
    geo.setAttribute('aGlyph', new THREE.BufferAttribute(glyphs, 1));
    geo.setAttribute('aFlick', new THREE.BufferAttribute(flick, 1));

    const material = glyphMaterial(this.glyphAtlas, color);
    this.glyphMats.push(material); // flicker advanced in the render loop
    const cloud = new THREE.Points(geo, material);
    cloud.frustumCulled = false;
    cloud.userData.billboard = { phase: index }; // gentle yaw sway + bob
    return cloud;
  }

  // ── Gamification objects ──

  buildGamification() {
    this.gamGroup = new THREE.Group();
    // Sit the gamification cluster in front of the camera's mid-rail path so it
    // reads as a prominent luminous stop rather than off-scene set dressing.
    this.gamGroup.position.set(-1, 0, -10);
    this.gamGroup.scale.setScalar(1.5);

    // XP reactor core (icosahedron + inner glow sphere)
    const xpGroup = new THREE.Group();
    const outerGeo = new THREE.IcosahedronGeometry(1.5, 1);
    const outerMat = new THREE.MeshStandardMaterial({
      color: 0x111118,
      emissive: XP_COLOR,
      emissiveIntensity: 0.3,
      metalness: 0.8,
      roughness: 0.2,
      wireframe: true,
    });
    xpGroup.add(new THREE.Mesh(outerGeo, outerMat));
    const innerGeo = new THREE.SphereGeometry(0.6, 12, 12);
    const innerMat = new THREE.MeshBasicMaterial({ color: XP_COLOR, transparent: true, opacity: 0.7 });
    const innerMesh = new THREE.Mesh(innerGeo, innerMat);
    xpGroup.add(innerMesh);
    const xpLight = new THREE.PointLight(XP_COLOR, 0.8, 15);
    xpGroup.add(xpLight);
    this.gamification.xp = xpGroup;
    this.gamification.xpOuterMat = outerMat;
    this.gamification.xpInner = innerMesh;
    this.gamification.xpInnerMat = innerMat;
    this.gamification.xpLight = xpLight;
    this.gamGroup.add(xpGroup);

    // Rank insignia (octahedron with material upgrades)
    const rankGeo = new THREE.OctahedronGeometry(0.8, 0);
    const rankMat = new THREE.MeshStandardMaterial({
      color: 0x222228,
      emissive: 0x888888,
      emissiveIntensity: 0.2,
      metalness: 0.5,
      roughness: 0.6,
    });
    const rankMesh = new THREE.Mesh(rankGeo, rankMat);
    rankMesh.position.set(5, 0, 0);
    this.gamification.rank = rankMesh;
    this.gamification.rankMat = rankMat;
    this.gamGroup.add(rankMesh);

    // Badge shelf: one medallion per badge (BADGE_ORDER), on a rotating platform.
    // Each starts dim/locked; setGamificationState lights earned ones, and a
    // badge:unlock event plays the assemble animation on that medallion.
    const badgeGroup = new THREE.Group();
    badgeGroup.position.set(0, -3, -5);
    const shelfGeo = new THREE.CylinderGeometry(2, 2, 0.1, 24);
    const shelfMat = new THREE.MeshStandardMaterial({ color: 0x111118, metalness: 0.9, roughness: 0.1 });
    badgeGroup.add(new THREE.Mesh(shelfGeo, shelfMat));
    this.gamification.medallions = [];
    const n = BADGE_ORDER.length;
    for (let i = 0; i < n; i++) {
      const angle = (i / n) * Math.PI * 2;
      const mat = new THREE.MeshStandardMaterial({
        color: 0x111118, emissive: XP_COLOR, emissiveIntensity: 0.05, metalness: 0.8, roughness: 0.3,
      });
      const medallion = new THREE.Mesh(new THREE.CylinderGeometry(0.35, 0.35, 0.08, 16), mat);
      medallion.position.set(Math.cos(angle) * 1.5, 0.3, Math.sin(angle) * 1.5);
      medallion.rotation.x = Math.PI / 2;
      badgeGroup.add(medallion);
      this.gamification.medallions.push({ mesh: medallion, mat, assemble: null });
    }
    this.gamification.badges = badgeGroup;
    this.gamGroup.add(badgeGroup);

    // Streak pulse core
    const streakGeo = new THREE.SphereGeometry(0.4, 12, 12);
    const streakMat = new THREE.MeshBasicMaterial({ color: STREAK_COOL, transparent: true, opacity: 0.8 });
    const streakMesh = new THREE.Mesh(streakGeo, streakMat);
    streakMesh.position.set(-5, 1, 0);
    const streakLight = new THREE.PointLight(STREAK_COOL, 0.5, 10);
    streakMesh.add(streakLight);
    this.gamification.streak = streakMesh;
    this.gamification.streakMat = streakMat;
    this.gamification.streakLight = streakLight;
    this.gamGroup.add(streakMesh);

    this.scene.add(this.gamGroup);
  }

  // ── Set dressing ──

  buildDebris() {
    const geo = new THREE.OctahedronGeometry(0.3, 0);
    const mat = new THREE.MeshStandardMaterial({
      color: 0x222230,
      emissive: 0x44ff82,
      emissiveIntensity: 0.05,
      metalness: 0.6,
      roughness: 0.4,
    });
    this.debris = new THREE.InstancedMesh(geo, mat, DEBRIS_COUNT);
    const dummy = new THREE.Object3D();
    for (let i = 0; i < DEBRIS_COUNT; i++) {
      dummy.position.set(
        (Math.random() - 0.5) * 80,
        (Math.random() - 0.5) * 20 + FLOOR_Y + 5,
        (Math.random() - 0.5) * 160
      );
      dummy.rotation.set(Math.random() * Math.PI, Math.random() * Math.PI, 0);
      dummy.scale.setScalar(0.3 + Math.random() * 0.7);
      dummy.updateMatrix();
      this.debris.setMatrixAt(i, dummy.matrix);
    }
    this.debris.instanceMatrix.needsUpdate = true;
    this.scene.add(this.debris);
  }

  buildParallaxSilhouettes() {
    this.parallaxGroup = new THREE.Group();
    const mat = new THREE.LineBasicMaterial({ color: 0x1a1a2e, transparent: true, opacity: 0.25 });
    for (let i = 0; i < 8; i++) {
      const r = 4 + Math.random() * 8;
      const geo = new THREE.EdgesGeometry(new THREE.OctahedronGeometry(r));
      const shard = new THREE.LineSegments(geo, mat);
      shard.position.set(
        (Math.random() - 0.5) * 200,
        (Math.random() - 0.5) * 60,
        -80 - Math.random() * 100
      );
      shard.rotation.set(Math.random() * Math.PI, Math.random() * Math.PI, 0);
      this.parallaxGroup.add(shard);
    }
    this.scene.add(this.parallaxGroup);
  }

  // ── Public API for deck.js / camera.js ──

  setScrollT(t) {
    this.scrollT = t;
  }

  setPage(index) {
    const p = PAGE_POSES[index] || PAGE_POSES[0];
    this.pose = { ...p };
  }

  // Called by SceneCamera each frame
  setMouseLook(yaw, pitch) {
    this.mouseYaw = yaw;
    this.mousePitch = pitch;
  }

  // Set the deck reference so the consolidated loop can drive scroll tracking
  setDeck(deck) {
    this.deck = deck;
  }

  // ── Gamification: continuous state push from the SPA ──
  // { xpPct 0..100, level, rank, streak, earnedCount }
  setGamificationState(state = {}) {
    Object.assign(this.gamState, state);
    this.applyRankTier(this.gamState.rank);
    this.applyBadgeLit(this.gamState.earnedCount);
  }

  // Rank insignia material upgrades with rank (progression = material, not icon).
  applyRankTier(rank) {
    const mat = this.gamification.rankMat;
    if (!mat) return;
    const tier = RANK_TIERS.find(t => rank <= t.max) || RANK_TIERS[RANK_TIERS.length - 1];
    mat.color.setHex(tier.color);
    mat.emissive.setHex(tier.emissive);
    mat.emissiveIntensity = tier.emissiveIntensity;
    mat.metalness = tier.metalness;
    mat.roughness = tier.roughness;
    mat.needsUpdate = true;
    this.gamification.rankIridescent = tier.iridescent; // top tier cycles emissive hue in update
  }

  // Light medallions for earned badges; the rest stay dim/locked.
  applyBadgeLit(earnedCount) {
    const meds = this.gamification.medallions || [];
    for (let i = 0; i < meds.length; i++) {
      const earned = i < earnedCount;
      const target = earned ? 0.9 : 0.05;
      // Snap only if not mid-assemble (the assemble animation owns emissive then).
      if (!meds[i].assemble) meds[i].mat.emissiveIntensity = target;
      meds[i].earned = earned;
    }
  }

  // ── Gamification: discrete milestone events ──
  triggerLevelUp() {
    // Charge-then-release: a build-up pulse, then a flash + burst + FOV punch.
    this.levelUp = { start: this._now ?? performance.now(), released: false };
  }

  triggerBadgeUnlock(ids) {
    const meds = this.gamification.medallions || [];
    const t0 = this._now ?? performance.now();
    for (const id of ids) {
      const idx = BADGE_ORDER.indexOf(id);
      if (idx < 0 || !meds[idx]) continue;
      meds[idx].assemble = { start: t0 };
      meds[idx].mesh.scale.setScalar(0.01); // assembles from nothing
    }
  }

  // ── In-scene 3D particle bursts (GPU points; replaces 2D canvas for the
  // gamification objects — particles.js stays as the reduced-motion fallback) ──
  spawnBurst(position, colorHex, count = 50) {
    const positions = new Float32Array(count * 3);
    const velocities = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      positions[i * 3] = position.x;
      positions[i * 3 + 1] = position.y;
      positions[i * 3 + 2] = position.z;
      const dir = new THREE.Vector3(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).normalize();
      const speed = 4 + Math.random() * 8;
      velocities[i * 3] = dir.x * speed;
      velocities[i * 3 + 1] = dir.y * speed + 3;
      velocities[i * 3 + 2] = dir.z * speed;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    const mat = new THREE.PointsMaterial({
      color: colorHex, size: 0.7, transparent: true, opacity: 1,
      blending: THREE.AdditiveBlending, depthWrite: false, sizeAttenuation: true,
    });
    const points = new THREE.Points(geo, mat);
    points.frustumCulled = false;
    this.scene.add(points);
    this.bursts.push({ points, geo, mat, velocities, life: 1 });
  }

  updateBursts(dt) {
    for (let b = this.bursts.length - 1; b >= 0; b--) {
      const burst = this.bursts[b];
      const pos = burst.geo.attributes.position.array;
      const vel = burst.velocities;
      for (let i = 0; i < pos.length; i += 3) {
        vel[i] *= BURST_DRAG; vel[i + 1] *= BURST_DRAG; vel[i + 2] *= BURST_DRAG;
        vel[i + 1] += BURST_GRAVITY * dt;
        pos[i] += vel[i] * dt; pos[i + 1] += vel[i + 1] * dt; pos[i + 2] += vel[i + 2] * dt;
      }
      burst.geo.attributes.position.needsUpdate = true;
      burst.life -= dt * 1.1;
      burst.mat.opacity = Math.max(0, burst.life);
      if (burst.life <= 0) {
        this.scene.remove(burst.points);
        burst.geo.dispose();
        burst.mat.dispose();
        this.bursts.splice(b, 1);
      }
    }
  }

  // ── Render loop ──

  start() {
    if (this.running) return;
    this.running = true;
    window.addEventListener('resize', this.onResize);
    this.loop();
  }

  stop() {
    this.running = false;
    window.removeEventListener('resize', this.onResize);
  }

  loop() {
    if (!this.running) return;
    // Pause rendering when tab is hidden to save CPU/GPU
    if (document.hidden) {
      requestAnimationFrame(() => this.loop());
      return;
    }
    try {
      const now = performance.now();
      const dt = Math.min(0.05, (now - (this._lastFrame || now)) / 1000);
      this._lastFrame = now;
      this.frame(now, dt);
    } catch (e) {
      console.error('DeckScene loop error:', e);
    }
    requestAnimationFrame(() => this.loop());
  }

  // One frame of the consolidated update, factored out of loop() so it can be
  // stepped deterministically (tests) as well as driven by rAF.
  frame(now, dt) {
    const c = this.camera;
    this._now = now; // shared clock for event-driven choreography (level-up / assemble)

    // ── One consolidated loop drives every subsystem (no per-module rAF) ──
    // Advance the mouse look-around one frame, then read its damped offsets.
    this.mouseCamera?.update();
    this.mouseYaw = this.mouseCamera?.yaw || 0;
    this.mousePitch = this.mouseCamera?.pitch || 0;

    // ── Scroll → activity signal (drives atmosphere recede) ──
    const speed = Math.abs(this.scrollT - this.lastScrollT);
    this.lastScrollT = this.scrollT;
    const activeTarget = speed > SCROLL_ACTIVE_SPEED ? 1 : 0;
    this.scrollActivity += (activeTarget - this.scrollActivity) * ACTIVITY_DAMPING;
    const act = this.scrollActivity;

    // ── Background animation (slows while scrolling so the rail owns the stage) ──
    this.starGroup.rotation.y += STAR_SPIN_REST * (1 - (1 - STAR_SPIN_ACTIVE_FACTOR) * act);
    for (const shard of this.shards.children) {
      shard.rotation.x += shard.userData.spin.x;
      shard.rotation.y += shard.userData.spin.y;
    }

    // Atmosphere recede: denser fog + dimmer nebula/stars while actively scrolling.
    this.scene.fog.density = FOG_REST + (FOG_ACTIVE - FOG_REST) * act;
    const dim = 1 - (1 - BG_DIM_ACTIVE) * act;
    if (this.nebula) this.nebula.material.opacity = this.nebulaBaseOpacity * dim;
    for (const pts of this.starGroup.children) {
      pts.material.opacity = pts.material.userData.baseOpacity * dim;
    }

    // ── Camera rides the rail: scroll → position, mouse → glance on top ──
    let stepT = (this.scrollT - this.currentT) * SCROLL_DAMPING;
    if (stepT > MAX_T_SPEED) stepT = MAX_T_SPEED;
    else if (stepT < -MAX_T_SPEED) stepT = -MAX_T_SPEED;
    this.currentT += stepT;
    const t = this.currentT;
    this.railCurve.getPointAt(t, this._railPoint);
    this.railCurve.getTangentAt(t, this._tangent);
    c.position.copy(this._railPoint);
    // Face the direction of travel, then layer the small damped look-around
    // in local space (glance from inside the moving cart, not a track change).
    this._lookTarget.copy(this._railPoint).add(this._tangent);
    c.lookAt(this._lookTarget);
    c.rotateY(this.mouseYaw);
    c.rotateX(this.mousePitch);
    // Bank into the curve (roll ∝ horizontal tangent) for a dynamic ride feel.
    c.rotateZ(this._tangent.x * 0.18);

    // ── Waypoint updates ──
    this.updateWaypoints();

    // Advance the ASCII glyph-swarm flicker on every waypoint cloud.
    const gt = now * 0.001;
    for (const m of this.glyphMats) m.uniforms.uTime.value = gt;

    // End-of-rail destination model: slow spin + materialize scale-in.
    if (this.endModel) {
      const mz = this.endModel.userData.materialize;
      if (mz) {
        const k = Math.min(1, (now - mz.start) / mz.dur);
        this.endModel.scale.setScalar(1 - Math.pow(1 - k, 3));
        if (k >= 1) this.endModel.userData.materialize = null;
      }
      this.endModel.rotation.y += 0.004;
    }

    // ── Gamification updates (data-driven meshes + celebration choreography) ──
    this.updateGamification(now, dt);
    this.updateBursts(dt);

    // Level-up FOV punch: a quick dip that decays back to CAMERA_FOV.
    if (this.fovPunch > 0.001) {
      c.fov = CAMERA_FOV - this.fovPunch * FOV_PUNCH_DEG;
      c.updateProjectionMatrix();
      this.fovPunch *= FOV_PUNCH_DECAY;
    } else if (this.fovPunch !== 0) {
      this.fovPunch = 0;
      c.fov = CAMERA_FOV;
      c.updateProjectionMatrix();
    }

    // ── Render (through the bloom composer when it loaded and gated in) ──
    if (this.composer && this.bloomOK) this.composer.render();
    else this.renderer.render(this.scene, c);
    this.trackFps();
  }

  updateWaypoints() {
    let closestIdx = -1;
    let closestDist = Infinity;

    for (let i = 0; i < this.waypoints.length; i++) {
      const wp = this.waypoints[i];
      const data = wp.userData;

      // Materialize: eased scale-up (0 → 1) when a model first swaps in.
      const mz = data.mesh?.userData?.materialize;
      if (mz) {
        const k = Math.min(1, (performance.now() - mz.start) / mz.dur);
        data.mesh.scale.setScalar(1 - Math.pow(1 - k, 3)); // ease-out-cubic
        if (k >= 1) data.mesh.userData.materialize = null;
      }

      // Motion: real 3D models do a slow full spin (shows the geometry off);
      // the ASCII-art fallback clouds are flat, so they gently sway instead of
      // spinning edge-on and vanishing.
      const bb = data.mesh?.userData?.billboard;
      if (data.mesh?.userData?.spin?.y) {
        data.mesh.rotation.y += data.mesh.userData.spin.y;
      } else if (bb) {
        const t = performance.now() * 0.001 + bb.phase;
        data.mesh.rotation.y = Math.sin(t * 0.6) * 0.35;
        data.mesh.position.y = Math.sin(t * 1.1) * 0.12;
      }

      // Distance from camera (its actual, damped rail position) for focus detection
      const dist = Math.abs(this.currentT - data.t);
      if (dist < closestDist) {
        closestDist = dist;
        closestIdx = i;
      }

      // Emissive intensity based on focus
      const isActive = closestIdx === i && closestDist < WAYPOINT_FOCUS_RADIUS;
      const targetIntensity = isActive ? EMISSIVE_ACTIVE : EMISSIVE_BASE;
      const mat = data.mesh?.material;
      if (mat?.emissiveIntensity !== undefined) {
        mat.emissiveIntensity += (targetIntensity - mat.emissiveIntensity) * 0.1;
      }

      // Core light pulse for active waypoint
      if (data.coreMat) {
        const pulse = isActive ? 0.7 + Math.sin(performance.now() * 0.004) * 0.3 : 0.3;
        data.coreMat.opacity = pulse;
      }

      // Pedestal rim brightens on focus; rune ring slowly rotates for life.
      if (data.ringMat) {
        data.ringMat.opacity = isActive ? 0.95 : 0.5;
      }
      if (data.rune) {
        data.rune.rotation.z += isActive ? 0.02 : 0.006;
      }

      // Point light intensity
      if (data.light) {
        data.light.intensity = isActive ? 2.4 : 1.2;
      }
    }

    // Update active waypoint reference
    const newActive = closestIdx >= 0 && closestDist < WAYPOINT_FOCUS_RADIUS
      ? this.waypoints[closestIdx]
      : null;

    if (newActive !== this.activeWaypoint) {
      this.activeWaypoint = newActive;
      if (this.onWaypointChange) {
        this.onWaypointChange(newActive ? newActive.userData.module : null);
      }
    }
  }

  updateGamification(now, dt) {
    const t = now * 0.001;
    const g = this.gamification;

    // ── XP reactor: fill + emissive track XP toward the next level ──
    if (g.xp) {
      this.gamVisual.xpFill += (this.gamState.xpPct / 100 - this.gamVisual.xpFill) * GAM_EASE;
      const fill = this.gamVisual.xpFill;
      g.xp.rotation.y += 0.005;
      g.xp.rotation.x += 0.002;

      // Level-up: charge (ramp) → release (flash + burst + FOV punch) → settle.
      let charge = 0;
      if (this.levelUp) {
        const e = now - this.levelUp.start;
        if (e < LEVELUP_CHARGE_MS) {
          charge = e / LEVELUP_CHARGE_MS;
        } else {
          if (!this.levelUp.released) {
            this.levelUp.released = true;
            this.fovPunch = 1;
            g.xp.getWorldPosition(this._worldPos);
            this.spawnBurst(this._worldPos, XP_COLOR, 64);
          }
          charge = Math.max(0, 1 - (e - LEVELUP_CHARGE_MS) / LEVELUP_RELEASE_MS);
          if (e > LEVELUP_CHARGE_MS + LEVELUP_RELEASE_MS) this.levelUp = null;
        }
      }

      if (g.xpOuterMat) g.xpOuterMat.emissiveIntensity = 0.2 + fill * 0.8 + charge * 1.6;
      if (g.xpInner) g.xpInner.scale.setScalar(0.45 + fill * 0.85 + Math.sin(t * 2) * 0.05 + charge * 0.5);
      if (g.xpInnerMat) g.xpInnerMat.opacity = 0.45 + fill * 0.35 + Math.sin(t * 2) * 0.1;
      if (g.xpLight) g.xpLight.intensity = 0.4 + fill * 1.2 + Math.sin(t * 1.5) * 0.2 + charge * 2;
    }

    // ── Rank insignia: rotate; the top tier cycles emissive hue (iridescent) ──
    if (g.rank) {
      g.rank.rotation.y += 0.003;
      g.rank.rotation.x += 0.001;
      if (g.rankIridescent && g.rankMat) g.rankMat.emissive.setHSL((t * 0.12) % 1, 0.8, 0.55);
    }

    // ── Badge shelf: slow spin + per-medallion assemble animation ──
    if (g.badges) g.badges.rotation.y += 0.002;
    for (const m of (g.medallions || [])) {
      if (!m.assemble) continue;
      const k = Math.min(1, (now - m.assemble.start) / 900);
      const eased = 1 - Math.pow(1 - k, 3);
      m.mesh.scale.setScalar(0.01 + eased * 0.99);
      m.mesh.rotation.z += 0.3 * (1 - k);
      m.mat.emissiveIntensity = 0.05 + eased * 1.4;   // flash in
      if (k >= 1) {
        m.assemble = null;
        m.mesh.scale.setScalar(1);
        m.mesh.rotation.z = 0;
        m.mat.emissiveIntensity = m.earned ? 0.9 : 0.05;
        m.mesh.getWorldPosition(this._worldPos);
        this.spawnBurst(this._worldPos, XP_COLOR, 36);
      }
    }

    // ── Streak core: colour temperature + pulse rate scale with streak length ──
    if (g.streak && g.streakMat) {
      const target = Math.min(this.gamState.streak / STREAK_TARGET, 1);
      this.gamVisual.streakMix += (target - this.gamVisual.streakMix) * GAM_EASE;
      const mix = this.gamVisual.streakMix;
      g.streakMat.color.copy(this._coolColor).lerp(this._hotColor, mix);
      if (g.streakLight) g.streakLight.color.copy(g.streakMat.color);
      g.streak.scale.setScalar(0.8 + Math.sin(t * (2 + mix * 6)) * 0.15);
    }
  }

  trackFps() {
    const f = this.fps;
    if (f.degraded) return;
    f.frames++;
    const now = performance.now();
    if (now - f.last >= 1000) {
      f.slowSeconds = f.frames < 28 ? f.slowSeconds + 1 : 0;
      f.frames = 0;
      f.last = now;
      if (f.slowSeconds >= 3) {
        f.degraded = true;
        this.scene.remove(this.shards);
        // Shed the real costs too: the fullscreen bloom pass is the single
        // most expensive draw, and a lower pixel ratio cuts fill rate.
        // Direct render at 1x looks near-identical behind page content.
        this.bloomOK = false;
        try { this.renderer.setPixelRatio(1); } catch { /* noop */ }
      }
    }
  }

  dispose() {
    this.stop();
    document.removeEventListener('visibilitychange', this.onVisibility);
    gameBus.removeEventListener('level:up', this._onLevelUp);
    gameBus.removeEventListener('badge:unlock', this._onBadgeUnlock);
    this.scene.traverse((obj) => {
      obj.geometry?.dispose();
      if (obj.material) {
        obj.material.map?.dispose();
        obj.material.dispose();
      }
    });
    this.renderer.dispose();
  }
}
