import * as THREE from 'three';

// Interactive profile avatar: a small self-contained Three.js scene rendering a
// character that represents the user. Works with two kinds of models:
//   • rigged models with animation clips (e.g. RobotExpressive) → plays Idle,
//     and reactions like Wave / Dance / Jump on hover/click.
//   • static models with no clips (e.g. the undead figure) → procedural motion:
//     idle float + turntable, and click reactions (jump, spin, backflip, wobble).
//
// Fully isolated from the background DeckScene: own renderer + rAF loop, disposed
// when the user navigates away.

const CLICK_CLIPS = ['Wave', 'ThumbsUp', 'Dance', 'Jump', 'Yes', 'Punch'];
const PROC_REACTIONS = ['spin', 'wobble']; // no vertical jump — the avatar must not jump
const FADE = 0.3; // seconds — crossfade between animation clips

export class ProfileAvatar {
  constructor(canvas) {
    this.canvas = canvas;
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(35, 1, 0.1, 100);
    this.camera.position.set(0, 1.6, 7);

    // Bright neutral white studio lighting so the model shows its own textures/colors
    // (no palette tint on the avatar).
    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x30303a, 1.9));
    const key = new THREE.DirectionalLight(0xffffff, 3.0); key.position.set(3, 6, 5);
    const rim = new THREE.DirectionalLight(0xffffff, 1.3); rim.position.set(-5, 3, -4);
    const fill = new THREE.DirectionalLight(0xffffff, 1.4); fill.position.set(0, 2, 6); // frontal fill
    this.scene.add(key, rim, fill);

    this.clock = new THREE.Clock();
    this.pivot = new THREE.Group();   // reaction transforms (jump/spin/scale)
    this.root = null;                 // the fitted model (idle turntable)
    this.mode = 'proc';               // 'clip' | 'proc'
    this.mixer = null;
    this.actions = {};
    this.current = null;
    this.reaction = null;             // active procedural reaction
    this.running = false;
    this.reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    this.scene.add(this.pivot);
    this._onResize = () => this.resize();
    window.addEventListener('resize', this._onResize);
    this.resize();
  }

  async load(url = '/models/avatar.glb') {
    const { GLTFLoader } = await import('three/addons/loaders/GLTFLoader.js');
    const { DRACOLoader } = await import('three/addons/loaders/DRACOLoader.js');
    const dracoLoader = new DRACOLoader();
    dracoLoader.setDecoderPath('./vendor/three/examples/jsm/libs/draco/');
    const loader = new GLTFLoader();
    loader.setDRACOLoader(dracoLoader);
    const gltf = await loader.loadAsync(url);
    const model = gltf.scene;

    // Fit to frame and stand the feet on y=0, centered horizontally.
    const box = new THREE.Box3().setFromObject(model);
    const size = box.getSize(new THREE.Vector3());
    const center = box.getCenter(new THREE.Vector3());
    const s = 3.4 / (size.y || 1);
    model.scale.setScalar(s);
    model.position.set(-center.x * s, -box.min.y * s, -center.z * s);
    this.root = model;
    this.pivot.add(model);
    this.camera.lookAt(0, 1.7, 0);

    // Choose animation mode from what the model actually ships with.
    if (gltf.animations && gltf.animations.length) {
      this.mode = 'clip';
      this.mixer = new THREE.AnimationMixer(model);
      for (const clip of gltf.animations) this.actions[clip.name] = this.mixer.clipAction(clip);
      this.mixer.addEventListener('finished', () => this.idleClip());
      this.idleClip();
    } else {
      this.mode = 'proc'; // static mesh → procedural motion in loop()
    }

    this.start();

    if (!this.reducedMotion) {
      this.canvas.style.cursor = 'pointer';
      // No hover reaction — moving the cursor over the avatar must NOT make it jump.
      // Click still triggers a (non-jumping) spin/wobble reaction.
      this.canvas.addEventListener('click', () => this.reactClick());
    }
  }

  // ── Reactions (click only; no hover reaction, and never a jump) ──
  reactClick() {
    if (this.mode === 'clip') this.playClip(CLICK_CLIPS[(Math.random() * CLICK_CLIPS.length) | 0], true);
    else this.startProc(PROC_REACTIONS[(Math.random() * PROC_REACTIONS.length) | 0]);
  }

  // ── Clip mode (rigged models) ──
  idleClip() { this.playClip(this.actions.Idle ? 'Idle' : Object.keys(this.actions)[0], false); }
  playClip(name, once) {
    const next = this.actions[name];
    if (!next || next === this.current) return;
    next.reset().setLoop(once ? THREE.LoopOnce : THREE.LoopRepeat, once ? 1 : Infinity);
    next.clampWhenFinished = once;
    next.enabled = true;
    if (this.current) next.crossFadeFrom(this.current, FADE, false);
    next.play();
    this.current = next;
  }

  // ── Procedural mode (static models) ──
  startProc(type) {
    this.reaction = { type, start: performance.now(), dur: type === 'wobble' ? 700 : 900 };
  }

  start() { if (!this.running) { this.running = true; this.loop(); } }

  loop() {
    if (!this.running) return;
    requestAnimationFrame(() => this.loop());
    const dt = this.clock.getDelta();

    if (this.mode === 'clip') {
      this.mixer?.update(dt);
      if (this.root && !this.reducedMotion) this.root.rotation.y += 0.004;
    } else if (this.root) {
      const el = this.clock.elapsedTime;
      // Idle: slow turntable + gentle float.
      if (!this.reducedMotion) this.root.rotation.y += 0.005;
      const bob = this.reducedMotion ? 0 : Math.sin(el * 1.6) * 0.06;

      let py = 0, rx = 0, ry = 0, rz = 0, sc = 1;
      if (this.reaction) {
        const k = Math.min(1, (performance.now() - this.reaction.start) / this.reaction.dur);
        const ease = k * k * (3 - 2 * k);      // smoothstep
        const arc = Math.sin(k * Math.PI);     // 0 → 1 → 0
        switch (this.reaction.type) {
          case 'jump':     py = arc * 0.9; sc = 1 + arc * 0.08; break;
          case 'spin':     ry = ease * Math.PI * 2; break;
          case 'backflip': rx = ease * Math.PI * 2; py = arc * 0.5; break;
          case 'wobble':   rz = Math.sin(k * Math.PI * 4) * 0.35 * (1 - k); break;
        }
        if (k >= 1) this.reaction = null;
      }
      this.pivot.position.y = bob + py;
      this.pivot.rotation.set(rx, ry, rz);
      this.pivot.scale.setScalar(sc);
    }

    this.renderer.render(this.scene, this.camera);
  }

  resize() {
    const w = this.canvas.clientWidth || 220;
    const h = this.canvas.clientHeight || 260;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  dispose() {
    this.running = false;
    window.removeEventListener('resize', this._onResize);
    this.mixer?.stopAllAction();
    this.scene.traverse((o) => {
      o.geometry?.dispose();
      if (o.material) {
        (Array.isArray(o.material) ? o.material : [o.material]).forEach((m) => m.dispose());
      }
    });
    this.renderer.dispose();
  }
}
