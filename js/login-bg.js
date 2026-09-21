// Login-only 3D backdrop: "breach run". A forward flight through a wireframe
// tunnel — receding rings, tumbling shards, warp starfield — with cursor
// steering and a click-triggered speed burst. Deliberately different from the
// dashboard rail/mech. ASCII video remains the fallback; any failure here
// just keeps ASCII running.
import * as THREE from 'three';

// Race a dynamic import against a timeout so a slow CDN never blocks paint.
function importWithTimeout(specifier, ms = 3000) {
  return Promise.race([
    import(specifier),
    new Promise((_, reject) => setTimeout(() => reject(new Error(`import timeout: ${specifier}`)), ms)),
  ]);
}

const CORE_COLOR = 0x44ff82;
const RING_COLOR = 0x3ec9ff;
const STAR_COUNT = 700;
const RING_COUNT = 11;
const SHARD_COUNT = 22;
const TUNNEL_LEN = 150;

function circleLine(radius, color, opacity, segments = 72) {
  const pts = [];
  for (let i = 0; i <= segments; i++) {
    const a = (i / segments) * Math.PI * 2;
    pts.push(new THREE.Vector3(Math.cos(a) * radius, Math.sin(a) * radius, 0));
  }
  const geo = new THREE.BufferGeometry().setFromPoints(pts);
  return new THREE.Line(geo, new THREE.LineBasicMaterial({
    color, transparent: true, opacity,
    blending: THREE.AdditiveBlending, depthWrite: false,
  }));
}

export class LoginScene {
  constructor(canvasId = 'bgCanvas') {
    const canvas = document.getElementById(canvasId);
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: false });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.renderer.setClearColor(0x020308, 1);

    this.scene = new THREE.Scene();
    this.scene.fog = new THREE.FogExp2(0x020308, 0.016);

    this.scene.add(new THREE.AmbientLight(0x334455, 1.0));
    const key = new THREE.DirectionalLight(CORE_COLOR, 1.2);
    key.position.set(6, 10, 8);
    this.scene.add(key);

    this.baseFov = 58;
    this.camera = new THREE.PerspectiveCamera(
      this.baseFov, window.innerWidth / window.innerHeight, 0.1, 260,
    );
    this.camera.position.set(0, 0, 10);

    // — tunnel rings receding into the dark —
    this.rings = [];
    for (let i = 0; i < RING_COUNT; i++) {
      const radius = 4.5 + (i % 3) * 1.6;
      const green = i % 2 === 0;
      const ring = new THREE.Group();
      ring.add(circleLine(radius, green ? CORE_COLOR : RING_COLOR, green ? 0.85 : 0.6));
      const ticks = circleLine(radius, green ? CORE_COLOR : RING_COLOR, 0.3, 24);
      ticks.rotation.z = Math.PI / 24;
      ticks.scale.setScalar(1.02);
      ring.add(ticks);
      ring.position.z = 8 - (i / RING_COUNT) * TUNNEL_LEN;
      ring.rotation.z = Math.random() * Math.PI;
      ring.userData.spin = (green ? 1 : -1) * (0.0006 + Math.random() * 0.0009);
      this.scene.add(ring);
      this.rings.push(ring);
    }

    // — tumbling wireframe shards drifting past —
    this.shards = [];
    const shardGeos = [
      new THREE.TetrahedronGeometry(0.7),
      new THREE.OctahedronGeometry(0.55),
      new THREE.BoxGeometry(0.6, 0.6, 0.6),
    ];
    for (let i = 0; i < SHARD_COUNT; i++) {
      const m = new THREE.LineSegments(
        new THREE.WireframeGeometry(shardGeos[i % shardGeos.length]),
        new THREE.LineBasicMaterial({
          color: i % 3 === 0 ? RING_COLOR : CORE_COLOR,
          transparent: true, opacity: 0.55,
          blending: THREE.AdditiveBlending, depthWrite: false,
        }),
      );
      const r = 3 + Math.random() * 8;
      const a = Math.random() * Math.PI * 2;
      m.position.set(Math.cos(a) * r, Math.sin(a) * r, 8 - Math.random() * TUNNEL_LEN);
      m.rotation.set(Math.random() * 3, Math.random() * 3, 0);
      m.userData = {
        rx: (Math.random() - 0.5) * 0.02,
        ry: (Math.random() - 0.5) * 0.02,
        drift: 0.4 + Math.random() * 0.8,
      };
      this.scene.add(m);
      this.shards.push(m);
    }

    // — warp starfield (stretched into streaks at speed) —
    const starPos = [];
    for (let i = 0; i < STAR_COUNT; i++) {
      const r = 2 + Math.random() * 16;
      const a = Math.random() * Math.PI * 2;
      starPos.push(Math.cos(a) * r, Math.sin(a) * r, 8 - Math.random() * TUNNEL_LEN);
    }
    const starGeo = new THREE.BufferGeometry();
    starGeo.setAttribute('position', new THREE.Float32BufferAttribute(starPos, 3));
    this.stars = new THREE.Points(starGeo, new THREE.PointsMaterial({
      color: 0xbfe9d4, size: 0.14, transparent: true, opacity: 0.85,
      depthWrite: false, blending: THREE.AdditiveBlending,
    }));
    this.scene.add(this.stars);

    // — distant core glow the tunnel flies toward —
    const core = new THREE.Mesh(
      new THREE.SphereGeometry(1.4, 24, 24),
      new THREE.MeshBasicMaterial({ color: CORE_COLOR }),
    );
    core.position.set(0, 0, -TUNNEL_LEN + 10);
    this.scene.add(core);
    this.coreGlow = new THREE.PointLight(CORE_COLOR, 60, 90);
    this.coreGlow.position.copy(core.position);
    this.scene.add(this.coreGlow);

    this.mouseCamera = null; // injected SceneCamera (cursor look-around)
    this.speed = 9;          // cruise velocity (units/sec)
    this.burst = 0;          // click-triggered warp burst, decays to 0
    this.running = false;
    this.last = performance.now();

    this.onResize = () => {
      this.camera.aspect = window.innerWidth / window.innerHeight;
      this.camera.updateProjectionMatrix();
      this.renderer.setSize(window.innerWidth, window.innerHeight);
      this.composer?.setSize(window.innerWidth, window.innerHeight);
    };
    this.onVisibility = () => {
      if (document.hidden) {
        this._resumeAfterHide = this.running;
        this.stop();
      } else if (this._resumeAfterHide) {
        this._resumeAfterHide = false;
        this.start();
      }
    };
    // Registered once for the instance lifetime — stop() never removes it,
    // or minimize/restore can never wake the scene (same contract as DeckScene).
    this._resumeAfterHide = false;
    document.addEventListener('visibilitychange', this.onVisibility);
    this.onClick = () => { this.burst = Math.min(this.burst + 0.9, 1.4); };
    this.composer = null;
  }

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
      composer.addPass(new UnrealBloomPass(size, 0.85, 0.55, 0.55));
      this.composer = composer;
      if (composer.setPixelRatio) composer.setPixelRatio(Math.min(window.devicePixelRatio, 1) * 0.5);
      // Quality gate (mirrors DeckScene): skip fullscreen bloom where it
      // can't be appreciated or costs too much.
      this.bloomOK = !window.matchMedia('(prefers-reduced-motion: reduce)').matches
        && !window.matchMedia('(prefers-reduced-transparency: reduce)').matches
        && Math.min(window.innerWidth, window.innerHeight) >= 500
        && !(navigator.connection && navigator.connection.saveData);
    } catch (e) {
      console.warn('LoginScene: bloom unavailable, rendering without postprocessing', e);
      this.composer = null;
    }
  }

  start() {
    if (this.running) return;
    this.running = true;
    window.addEventListener('resize', this.onResize);
    window.addEventListener('pointerdown', this.onClick);
    this.last = performance.now();
    this.loop();
  }

  stop() {
    this.running = false;
    window.removeEventListener('resize', this.onResize);
    window.removeEventListener('pointerdown', this.onClick);
  }

  loop() {
    if (!this.running) return;
    if (document.hidden) {
      requestAnimationFrame(() => this.loop());
      return;
    }
    try {
      const now = performance.now();
      const dt = Math.min(0.05, (now - this.last) / 1000);
      this.last = now;

      this.mouseCamera?.update();
      const yaw = this.mouseCamera?.yaw || 0;
      const pitch = this.mouseCamera?.pitch || 0;

      // Warp burst decays; velocity + FOV punch follow it.
      this.burst = Math.max(0, this.burst - dt * 0.55);
      const vel = this.speed * (1 + this.burst * 5);
      const fov = this.baseFov + this.burst * 22;
      if (Math.abs(this.camera.fov - fov) > 0.01) {
        this.camera.fov += (fov - this.camera.fov) * 0.12;
        this.camera.updateProjectionMatrix();
      }

      // Rings stream past and wrap.
      for (const ring of this.rings) {
        ring.position.z += vel * dt;
        ring.rotation.z += ring.userData.spin * (1 + this.burst * 4);
        if (ring.position.z > 10) ring.position.z -= TUNNEL_LEN;
      }
      // Shards tumble past at their own drift.
      for (const s of this.shards) {
        s.position.z += vel * s.userData.drift * dt;
        s.rotation.x += s.userData.rx;
        s.rotation.y += s.userData.ry;
        if (s.position.z > 10) {
          s.position.z -= TUNNEL_LEN;
          const r = 3 + Math.random() * 8;
          const a = Math.random() * Math.PI * 2;
          s.position.x = Math.cos(a) * r;
          s.position.y = Math.sin(a) * r;
        }
      }
      // Stars streak past — alternate halves per frame; imperceptible at
      // streak speed, halves attribute churn (plans/012).
      this._starParity = !this._starParity;
      const sp = this.stars.geometry.attributes.position;
      for (let i = this._starParity ? 0 : 1; i < sp.count; i += 2) {
        let z = sp.getZ(i) + vel * dt * 1.4 * 2;
        if (z > 10) z -= TUNNEL_LEN;
        sp.setZ(i, z);
      }
      sp.needsUpdate = true;

      // Cursor steers the flight path; gentle idle sway when still.
      const t = now / 1000;
      const swayX = Math.sin(t * 0.3) * 0.25;
      const swayY = Math.cos(t * 0.23) * 0.18;
      this.camera.position.x += ((yaw * 9 + swayX) - this.camera.position.x) * 0.06;
      this.camera.position.y += ((-pitch * 6 + swayY) - this.camera.position.y) * 0.06;
      this.camera.position.z = 10;
      this.camera.lookAt(this.camera.position.x * 0.4, this.camera.position.y * 0.4, -30);
      this.camera.rotation.z += ((-yaw * 0.12) - this.camera.rotation.z) * 0.06;

      if (this.composer && this.bloomOK) this.composer.render();
      else this.renderer.render(this.scene, this.camera);
    } catch (e) {
      console.error('LoginScene loop error:', e);
    }
    requestAnimationFrame(() => this.loop());
  }
}
