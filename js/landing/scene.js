// ZAP-LABS cinematic landing — original procedural cyber-range world.
// One continuous environment along -Z; the scroll journey (journey.js)
// drives the camera through 10 waypoints. No external models, images, or
// textures: richness comes from the procedural detail kit (detail.js —
// canvas textures, synthetic env map, chase lights) plus the post chain.
// Original design — no third-party scene copied.
import * as THREE from 'three';
import { createPost } from './post.js';
import { createDetailKit } from './detail.js';

const SECTORS = [14, -16, -46, -116, -196, -276, -316, -356, -436, -496];

const NET_NODES = [
  { id: 'internet', name: 'INTERNET', status: 'PUBLIC', service: 'EDGE TRANSIT', ports: '—', risk: 'SOURCE', pos: [0, 10, -104] },
  { id: 'gateway', name: 'GATEWAY-01', status: 'ACTIVE', service: 'WAF + PROXY', ports: '80 / 443', risk: 'GUARDED', pos: [0, 6, -122] },
  { id: 'web', name: 'WEB-01', status: 'ACTIVE', service: 'NGINX', ports: '443', risk: 'EXPOSED', pos: [-14, 4, -140] },
  { id: 'api', name: 'API-02', status: 'ACTIVE', service: 'REST / JSON', ports: '443', risk: 'EXPOSED', pos: [0, 4, -144] },
  { id: 'admin', name: 'ADMIN-01', status: 'RESTRICTED', service: 'INTERNAL UI', ports: '8443', risk: 'PRIVILEGED', pos: [14, 4, -140] },
  { id: 'db', name: 'DB-01', status: 'ACTIVE', service: 'POSTGRES', ports: '5432', risk: 'CROWNED', pos: [-14, 1.5, -156] },
  { id: 'auth', name: 'AUTH-01', status: 'ACTIVE', service: 'OIDC / JWT', ports: '443', risk: 'IDENTITY', pos: [0, 1.5, -158] },
  { id: 'files', name: 'FILES-01', status: 'ACTIVE', service: 'OBJECT STORE', ports: '9000', risk: 'EXFIL', pos: [14, 1.5, -156] },
];

const NET_LINKS = [
  ['internet', 'gateway'], ['gateway', 'web'], ['gateway', 'api'], ['gateway', 'admin'],
  ['web', 'db'], ['api', 'auth'], ['api', 'db'], ['admin', 'auth'], ['admin', 'files'], ['web', 'files'],
];

const CHAIN_STAGES = ['RECON', 'ENUMERATION', 'DISCOVERY', 'EXPLOITATION', 'PRIVILEGE', 'CAPTURE'];

function statusColor(status) {
  if (status === 'PUBLIC') return 0x7C5CFF;
  if (status === 'RESTRICTED') return 0xFFB020;
  if (status === 'PRIVILEGED' || status === 'CROWNED') return 0xFF3B4E;
  return 0x00D9FF;
}

export async function createRangeScene(canvas, opts = {}) {
  const mobile = !!opts.mobile;
  // Frame yields split the world build into sub-50ms tasks (no 300ms+ long
  // task on load). setTimeout — not rAF — so a background tab still builds.
  const frame = () => new Promise((r) => setTimeout(r, 0));
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: !mobile, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, mobile ? 1.25 : 2));
  renderer.setClearColor(0x03070d, 1);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.0;
  // manual info reset each frame so info() counts every composer pass
  renderer.info.autoReset = false;

  const scene = new THREE.Scene();
  scene.fog = new THREE.FogExp2(0x03070d, mobile ? 0.0095 : 0.0072);
  // Sector color grade: the fog itself shifts hue as the journey descends.
  // One entry per waypoint: boot, trailer, enter, surface, chain, work,
  // stack, defense, terminal, finale.
  const FOG_GRADE = [0x03070d, 0x030b14, 0x030a12, 0x04141c, 0x051420, 0x071226, 0x061423, 0x051a24, 0x040f14, 0x030c14].map((c) => new THREE.Color(c));
  const _fogA = new THREE.Color();

  const camera = new THREE.PerspectiveCamera(60, 1, 0.1, 900);
  camera.userData.baseFov = 60;

  // Cinematic post chain (bloom + film grade). Skipped on low-power
  // devices and when the caller opts out — the tick falls back to a
  // direct render and CSS handles the grain/vignette instead.
  const post = opts.post === false ? null : createPost(renderer, scene, camera);
  let bank = 0;
  let lastCamX = 0;
  let fovKick = 0;
  let lastFov = 60;
  let shakeAmp = opts.post === false ? 0 : 1;

  scene.add(new THREE.AmbientLight(0x24425e, 1.4));
  scene.add(new THREE.HemisphereLight(0x2a5a7a, 0x05080e, 0.3));
  const key = new THREE.DirectionalLight(0x88bbff, 0.7);
  key.position.set(30, 60, 40);
  scene.add(key);
  const camLight = new THREE.PointLight(0x00d9ff, 60, 120, 1.8);
  scene.add(camLight);
  // Traveling practicals: a cyan key ahead, a green kicker behind.
  const secCyan = new THREE.PointLight(0x00d9ff, 90, 170, 1.8);
  const secGreen = new THREE.PointLight(0x39ff88, 60, 150, 1.8);
  scene.add(secCyan, secGreen);

  // Procedural detail kit: synthetic env map for the PBR materials,
  // canvas textures, and scrolling chase-light materials.
  await frame();
  const detail = createDetailKit(renderer, scene);
  const anim = []; // per-frame detail updaters: fn(dt, t)
  // distance-faded labels: sprites near the lens fade out so flythroughs
  // never fill the frame with clipped text
  const fadeTags = [];
  const _tv = new THREE.Vector3();
  function fadeTag(sp, base) {
    sp.material.opacity = base;
    fadeTags.push({ sp, base });
    return sp;
  }

  const pickables = [];
  const clock = new THREE.Clock();
  let running = true;
  let rafId = 0;
  let frozen = false;
  const api = { frozen: false };

  const dummy = new THREE.Object3D();
  const rand = (() => { let s = 1337; return () => (s = (s * 16807) % 2147483647) / 2147483647; })();

  // ---- floor grid + starfield + dust ----
  const grid = new THREE.GridHelper(700, 70, 0x0e3a4d, 0x0a2233);
  grid.position.y = -8;
  grid.material.transparent = true;
  grid.material.opacity = 0.5;
  scene.add(grid);

  function dotTexture() {
    const c = document.createElement('canvas');
    c.width = 64; c.height = 64;
    const g = c.getContext('2d');
    const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
    grad.addColorStop(0, 'rgba(255,255,255,1)');
    grad.addColorStop(0.35, 'rgba(255,255,255,0.45)');
    grad.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = grad;
    g.fillRect(0, 0, 64, 64);
    return new THREE.CanvasTexture(c);
  }
  const dotTex = dotTexture();
  function makePoints(count, spread, size, color, opacity, additive) {
    const geo = new THREE.BufferGeometry();
    const pos = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      pos[i * 3] = (rand() - 0.5) * spread.x;
      pos[i * 3 + 1] = rand() * spread.y - 6;
      pos[i * 3 + 2] = spread.z0 - rand() * spread.zLen;
    }
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    const mat = new THREE.PointsMaterial({ color, size, map: dotTex, transparent: true, opacity,
      sizeAttenuation: true, depthWrite: false, blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending });
    const pts = new THREE.Points(geo, mat);
    scene.add(pts);
    return pts;
  }
  makePoints(mobile ? 260 : 850, { x: 420, y: 150, z0: 60, zLen: 680 }, 0.45, 0x9fd8ff, 0.75, false);
  // dust stays out of the flight corridor (camera band y≈0..12, |x|<10):
  // near-lens motes would render as giant soft blobs.
  const dust = makePoints(mobile ? 120 : 380, { x: 90, y: 26, z0: 30, zLen: 600 }, 0.22, 0x00d9ff, 0.5, true);

  // ---- roadside server blocks (instanced) + window lights ----
  const blockCount = mobile ? 90 : 220;
  const blockGeo = new THREE.BoxGeometry(1.6, 3.4, 1.6);
  const blockMat = new THREE.MeshStandardMaterial({ color: 0x0a1520, roughness: 0.55, metalness: 0.75 });
  const blocks = new THREE.InstancedMesh(blockGeo, blockMat, blockCount);
  const winGeo = new THREE.PlaneGeometry(0.9, 0.12);
  const winMat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.75, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide });
  const wins = new THREE.InstancedMesh(winGeo, winMat, blockCount * 3);
  const winPalette = [new THREE.Color(0x00d9ff), new THREE.Color(0x00d9ff), new THREE.Color(0x39ff88), new THREE.Color(0xffb020)];
  let wi = 0;
  for (let i = 0; i < blockCount; i++) {
    const side = i % 2 === 0 ? -1 : 1;
    // keep the flight corridor clear: start behind the boot frame, well off-axis
    const x = side * (24 + rand() * 48);
    const z = -12 - rand() * 600;
    const s = 0.7 + rand() * 1.8;
    dummy.position.set(x, -8 + (3.4 * s) / 2, z);
    dummy.scale.set(s, s, s);
    dummy.rotation.y = rand() * Math.PI;
    dummy.updateMatrix();
    blocks.setMatrixAt(i, dummy.matrix);
    for (let k = 0; k < 3; k++) {
      dummy.position.set(x - side * 0.85 * s, -8 + (0.8 + k * 0.9) * s, z);
      dummy.scale.set(1, 1, 1);
      dummy.rotation.set(0, side > 0 ? -Math.PI / 2 : Math.PI / 2, 0);
      dummy.updateMatrix();
      wins.setMatrixAt(wi, dummy.matrix);
      wins.setColorAt(wi, winPalette[(rand() * winPalette.length) | 0]);
      wi++;
    }
  }
  wins.instanceColor.needsUpdate = true;
  scene.add(blocks, wins);

  // ---- sector 0: boot core (wireframe icosahedron + rings + glow) ----
  await frame();
  const core = new THREE.Group();
  core.position.set(0, 4, 0);
  const coreWire = new THREE.LineSegments(
    new THREE.EdgesGeometry(new THREE.IcosahedronGeometry(5, 1)),
    new THREE.LineBasicMaterial({ color: 0x00d9ff, transparent: true, opacity: 0.55 })
  );
  const coreGlow = new THREE.Mesh(
    new THREE.SphereGeometry(2.2, 24, 24),
    new THREE.MeshBasicMaterial({ color: 0x39ff88, transparent: true, opacity: 0.16, blending: THREE.AdditiveBlending, depthWrite: false })
  );
  core.add(coreWire, coreGlow);
  // counter-rotating inner core: depth inside the wireframe shell
  const coreInner = new THREE.LineSegments(
    new THREE.EdgesGeometry(new THREE.IcosahedronGeometry(2.6, 0)),
    new THREE.LineBasicMaterial({ color: 0x39ff88, transparent: true, opacity: 0.7 })
  );
  core.add(coreInner);
  // floor emblem: static ring + tick marks under the core
  const emblem = new THREE.Mesh(
    new THREE.RingGeometry(8.6, 8.85, 96),
    new THREE.MeshBasicMaterial({ color: 0x00d9ff, transparent: true, opacity: 0.35, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, depthWrite: false })
  );
  emblem.rotation.x = -Math.PI / 2;
  emblem.position.set(0, -7.9, 0);
  scene.add(emblem);
  const tickGeo = new THREE.BoxGeometry(0.18, 0.06, 0.9);
  const tickMat = new THREE.MeshBasicMaterial({ color: 0x39ff88, transparent: true, opacity: 0.5, blending: THREE.AdditiveBlending, depthWrite: false });
  const ticks = new THREE.InstancedMesh(tickGeo, tickMat, mobile ? 24 : 48);
  for (let i = 0; i < (mobile ? 24 : 48); i++) {
    const a = (i / (mobile ? 24 : 48)) * Math.PI * 2;
    dummy.position.set(Math.cos(a) * 10.1, -7.9, Math.sin(a) * 10.1);
    dummy.scale.set(1, 1, i % 4 === 0 ? 1.8 : 1);
    dummy.rotation.set(0, -a, 0);
    dummy.updateMatrix();
    ticks.setMatrixAt(i, dummy.matrix);
  }
  scene.add(ticks);
  anim.push((dt) => { coreInner.rotation.y -= dt * 0.35; coreInner.rotation.x += dt * 0.12; });
  const bootRings = [];
  for (let i = 0; i < 3; i++) {
    const ring = new THREE.Mesh(
      new THREE.RingGeometry(6.5 + i * 2.4, 6.7 + i * 2.4, 72),
      new THREE.MeshBasicMaterial({ color: i === 1 ? 0x39ff88 : 0x2684ff, transparent: true, opacity: 0.3, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, depthWrite: false })
    );
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = -3;
    core.add(ring);
    bootRings.push(ring);
  }
  scene.add(core);
  let bootLevel = 0; // 0..1 wake-up driven by journey

  // ---- network core: the hero machine (racks + glowing reactor heart) ----
  // Off-axis so the flight path stays clear; the boot sequence wakes it.
  const coreRig = new THREE.Group();
  coreRig.position.set(30, 0, -32);
  coreRig.scale.setScalar(0.85);
  scene.add(coreRig);
  const rigMetal = new THREE.MeshStandardMaterial({ color: 0x0d1826, roughness: 0.35, metalness: 0.9 });
  const platform = new THREE.Mesh(new THREE.CylinderGeometry(10, 12, 1.4, 24), rigMetal);
  platform.position.y = -7.3;
  coreRig.add(platform);
  const rackGeo = new THREE.BoxGeometry(2.4, 13, 2.4);
  const rackPos = [[-6.5, -1, -4.5], [6.5, -1, -4.5], [-6.5, -1, 4.5], [6.5, -1, 4.5]];
  for (const [rx, ry, rz] of rackPos) {
    const rack = new THREE.Mesh(rackGeo, rigMetal);
    rack.position.set(rx, ry, rz);
    coreRig.add(rack);
  }
  const rackLightGeo = new THREE.PlaneGeometry(1.5, 0.14);
  const rackLightMat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.85, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide });
  const rackLights = new THREE.InstancedMesh(rackLightGeo, rackLightMat, 32);
  const rackPalette = [new THREE.Color(0x39ff88), new THREE.Color(0x00d9ff), new THREE.Color(0x39ff88), new THREE.Color(0xffb020)];
  let rli = 0;
  for (const [rx, , rz] of rackPos) {
    for (let k = 0; k < 8; k++) {
      dummy.position.set(rx, -6 + k * 1.35, rz + (rz > 0 ? 1.21 : -1.21));
      dummy.scale.set(1, 1, 1);
      dummy.rotation.set(0, 0, 0);
      dummy.updateMatrix();
      rackLights.setMatrixAt(rli, dummy.matrix);
      rackLights.setColorAt(rli, rackPalette[(rand() * rackPalette.length) | 0]);
      rli++;
    }
  }
  rackLights.instanceColor.needsUpdate = true;
  coreRig.add(rackLights);
  // status-light shimmer: cheap shared-material blink, no per-instance cost
  anim.push((dt, t) => { rackLightMat.opacity = 0.68 + Math.sin(t * 3.1) * 0.22; });
  const heartMat = new THREE.MeshStandardMaterial({ color: 0x06120c, roughness: 0.25, metalness: 0.6, emissive: 0x39ff88, emissiveIntensity: 0 });
  const heart = new THREE.Mesh(new THREE.SphereGeometry(2.4, 28, 28), heartMat);
  heart.position.set(0, 1.5, 0);
  coreRig.add(heart);
  const heartHalo = new THREE.Mesh(
    new THREE.SphereGeometry(3.4, 24, 24),
    new THREE.MeshBasicMaterial({ color: 0x39ff88, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false })
  );
  heartHalo.position.copy(heart.position);
  coreRig.add(heartHalo);
  const rigRings = [];
  for (const [rr, tilt, speed] of [[4.4, 0.5, 0.4], [5.6, -0.35, -0.28]]) {
    const ring = new THREE.Mesh(
      new THREE.TorusGeometry(rr, 0.12, 10, 72),
      new THREE.MeshBasicMaterial({ color: 0x00d9ff, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false })
    );
    ring.position.copy(heart.position);
    ring.rotation.x = Math.PI / 2 + tilt;
    ring.userData.speed = speed;
    coreRig.add(ring);
    rigRings.push(ring);
  }
  const beam = new THREE.Mesh(
    new THREE.CylinderGeometry(0.45, 0.9, 17, 12, 1, true),
    new THREE.MeshBasicMaterial({ color: 0x39ff88, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide })
  );
  beam.position.set(0, 2, 0);
  coreRig.add(beam);
  const rigLight = new THREE.PointLight(0x39ff88, 0, 90, 1.8);
  rigLight.position.set(30, 4, -32);
  scene.add(rigLight);
  // cable conduits: rack tops converge on the heart (rig-local coords)
  for (const [rx, , rz] of rackPos) {
    const curve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(rx, 6, rz),
      new THREE.Vector3(rx * 0.4, 4.5, rz * 0.4),
      new THREE.Vector3(0, 2.6, 0),
    ]);
    coreRig.add(new THREE.Mesh(
      new THREE.TubeGeometry(curve, 16, 0.09, 6, false),
      new THREE.MeshStandardMaterial({ color: 0x101c2a, roughness: 0.5, metalness: 0.8 })
    ));
  }

  // ---- sector 1: gate arch ----
  await frame();
  const gateMat = new THREE.MeshStandardMaterial({ color: 0x0c1826, roughness: 0.4, metalness: 0.85 });
  const gateEdge = new THREE.LineBasicMaterial({ color: 0x00d9ff, transparent: true, opacity: 0.8 });
  for (const sx of [-9, 9]) {
    const tower = new THREE.Mesh(new THREE.BoxGeometry(3, 26, 3), gateMat);
    tower.position.set(sx, 5, -60);
    const edge = new THREE.LineSegments(new THREE.EdgesGeometry(tower.geometry), gateEdge);
    edge.position.copy(tower.position);
    scene.add(tower, edge);
  }
  const lintel = new THREE.Mesh(new THREE.BoxGeometry(21, 2.4, 3), gateMat);
  lintel.position.set(0, 17.5, -60);
  const lintelEdge = new THREE.LineSegments(new THREE.EdgesGeometry(lintel.geometry), gateEdge);
  lintelEdge.position.copy(lintel.position);
  scene.add(lintel, lintelEdge);
  // chevron guidance strips marching toward the gate on each tower face
  const chevGeo = new THREE.PlaneGeometry(1.7, 0.42);
  const chevL = detail.chaser(detail.stripeTexture('#00d9ff'), 0.9, 0x00d9ff, 0.85);
  const chevR = detail.chaser(detail.stripeTexture('#39ff88'), -0.9, 0x39ff88, 0.85);
  const chevRows = mobile ? 3 : 5;
  const chevrons = new THREE.InstancedMesh(chevGeo, chevL, chevRows);
  const chevronsR = new THREE.InstancedMesh(chevGeo, chevR, chevRows);
  for (let k = 0; k < chevRows; k++) {
    dummy.position.set(-9, -2 + k * 3.4, -58.4);
    dummy.scale.set(1, 1, 1);
    dummy.rotation.set(0, 0, 0);
    dummy.updateMatrix();
    chevrons.setMatrixAt(k, dummy.matrix);
    dummy.position.set(9, -2 + k * 3.4, -58.4);
    dummy.updateMatrix();
    chevronsR.setMatrixAt(k, dummy.matrix);
  }
  scene.add(chevrons, chevronsR);

  // ---- sector 1b: trailer holo tags (live range stats via opts) ----
  if (opts.stats) {
    const tags = [
      [`${opts.stats.labs} LIVE TARGETS`, '#00d9ff', [-15, 8.5, -14]],
      [`${opts.stats.modules} VULN CLASSES`, '#39ff88', [15, 7, -18]],
      [`${opts.stats.points} PTS ON BOARD`, '#ffb020', [-14, 4.5, -22]],
    ];
    for (const [text, color, p] of tags) {
      const sp = fadeTag(detail.labelSprite(text, color, 1.1), 0.9);
      sp.position.set(...p);
      scene.add(sp);
    }
  }

  // ---- sector 2: network graph ----
  await frame();
  const netGroup = new THREE.Group();
  scene.add(netGroup);
  const nodeById = {};
  const nodeGeo = new THREE.SphereGeometry(1.5, 24, 24);
  for (const n of NET_NODES) {
    const mat = new THREE.MeshBasicMaterial({ color: statusColor(n.status), transparent: true, opacity: 0.92 });
    const mesh = new THREE.Mesh(nodeGeo, mat);
    mesh.position.set(...n.pos);
    mesh.userData = { kind: 'net', ...n };
    const halo = new THREE.Mesh(
      new THREE.SphereGeometry(1.75, 16, 16),
      new THREE.MeshBasicMaterial({ color: statusColor(n.status), transparent: true, opacity: 0.1, blending: THREE.AdditiveBlending, depthWrite: false })
    );
    mesh.add(halo);
    netGroup.add(mesh);
    pickables.push(mesh);
    nodeById[n.id] = new THREE.Vector3(...n.pos);
  }
  const linkGeo = new THREE.BufferGeometry();
  const linkPos = new Float32Array(NET_LINKS.length * 6);
  NET_LINKS.forEach(([a, b], i) => {
    const va = nodeById[a], vb = nodeById[b];
    linkPos.set([va.x, va.y, va.z, vb.x, vb.y, vb.z], i * 6);
  });
  linkGeo.setAttribute('position', new THREE.BufferAttribute(linkPos, 3));
  netGroup.add(new THREE.LineSegments(linkGeo, new THREE.LineBasicMaterial({ color: 0x1b5f7d, transparent: true, opacity: 0.85 })));
  // physical cable conduits under the signal lines
  const cableMat = new THREE.MeshStandardMaterial({ color: 0x0d1723, roughness: 0.5, metalness: 0.8 });
  for (const [a, b] of NET_LINKS) {
    const va = nodeById[a], vb = nodeById[b];
    const mid = new THREE.Vector3().addVectors(va, vb).multiplyScalar(0.5);
    mid.y -= 0.55;
    const curve = new THREE.CatmullRomCurve3([va, mid, vb]);
    netGroup.add(new THREE.Mesh(new THREE.TubeGeometry(curve, 12, 0.055, 6, false), cableMat));
  }

  // data pulses traveling the links
  const PULSES = mobile ? 14 : 30;
  const pulseGeo = new THREE.SphereGeometry(0.22, 8, 8);
  const pulseMat = new THREE.MeshBasicMaterial({ color: 0x39ff88, blending: THREE.AdditiveBlending, transparent: true, opacity: 0.95, depthWrite: false });
  const pulses = new THREE.InstancedMesh(pulseGeo, pulseMat, PULSES);
  const pulseState = [];
  for (let i = 0; i < PULSES; i++) {
    pulseState.push({ link: (rand() * NET_LINKS.length) | 0, t: rand(), speed: 0.25 + rand() * 0.5 });
  }
  scene.add(pulses);
  // floating name tags + base discs so each node reads at a glance
  for (const n of NET_NODES) {
    const tag = fadeTag(detail.labelSprite(n.name, '#9fd8ff', 1.0), 0.85);
    tag.position.set(n.pos[0], n.pos[1] + 2.6, n.pos[2]);
    netGroup.add(tag);
  }
  const discGeo = new THREE.RingGeometry(2.0, 2.3, 40);
  const discMat = new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.4, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, depthWrite: false });
  const discs = new THREE.InstancedMesh(discGeo, discMat, NET_NODES.length);
  NET_NODES.forEach((n, i) => {
    dummy.position.set(n.pos[0], -7.9, n.pos[2]);
    dummy.scale.set(1, 1, 1);
    dummy.rotation.set(-Math.PI / 2, 0, 0);
    dummy.updateMatrix();
    discs.setMatrixAt(i, dummy.matrix);
    discs.setColorAt(i, new THREE.Color(statusColor(n.status)));
  });
  discs.instanceColor.needsUpdate = true;
  netGroup.add(discs);

  // ---- sector 3: attack chain pillars + path ----
  await frame();
  const CHAIN = CHAIN_STAGES.map((name, i) => ({ name, x: -20 + i * 8, z: -196 - Math.abs(i - 2.5) * 4 }));
  const chainGroup = new THREE.Group();
  scene.add(chainGroup);
  const stageMeshes = [];
  const pillarGeo = new THREE.CylinderGeometry(1.1, 1.5, 9, 6);
  CHAIN.forEach((s, i) => {
    const mat = new THREE.MeshStandardMaterial({ color: 0x0c1826, roughness: 0.4, metalness: 0.85, emissive: 0x000000 });
    const m = new THREE.Mesh(pillarGeo, mat);
    m.position.set(s.x, -3.5, s.z);
    m.userData = { kind: 'stage', name: s.name, index: i };
    const ringM = new THREE.Mesh(
      new THREE.RingGeometry(1.7, 2.05, 40),
      new THREE.MeshBasicMaterial({ color: 0x39ff88, transparent: true, opacity: 0.12, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, depthWrite: false })
    );
    ringM.rotation.x = -Math.PI / 2;
    ringM.position.set(s.x, -7.9, s.z);
    const capM = new THREE.Mesh(
      new THREE.BoxGeometry(1.5, 0.28, 1.5),
      new THREE.MeshStandardMaterial({ color: 0x0c1826, roughness: 0.4, metalness: 0.8, emissive: 0x000000 })
    );
    capM.position.set(s.x, 1.15, s.z);
    const coneM = new THREE.Mesh(
      new THREE.ConeGeometry(1.5, 7, 20, 1, true),
      new THREE.MeshBasicMaterial({ color: 0x39ff88, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide })
    );
    coneM.position.set(s.x, -4, s.z);
    chainGroup.add(m, ringM, capM, coneM);
    pickables.push(m);
    stageMeshes.push({ mesh: m, ring: ringM, cap: capM, cone: coneM });
  });
  const chainCurve = new THREE.CatmullRomCurve3(CHAIN.map((s) => new THREE.Vector3(s.x, 1.5, s.z)));
  const chainPath = new THREE.Line(
    new THREE.BufferGeometry().setFromPoints(chainCurve.getPoints(120)),
    new THREE.LineBasicMaterial({ color: 0x39ff88, transparent: true, opacity: 0.2 })
  );
  chainGroup.add(chainPath);
  // luminous conduit under the signal line + floating stage tags
  chainGroup.add(new THREE.Mesh(
    new THREE.TubeGeometry(chainCurve, 60, 0.08, 6, false),
    new THREE.MeshBasicMaterial({ color: 0x39ff88, transparent: true, opacity: 0.12, blending: THREE.AdditiveBlending, depthWrite: false })
  ));
  CHAIN.forEach((s, i) => {
    const tag = fadeTag(detail.labelSprite(`0${i + 1} · ${s.name}`, '#39ff88', 0.5), 0.9);
    tag.position.set(s.x, 4.4, s.z);
    chainGroup.add(tag);
  });
  let chainLit = 0;
  const CHAIN_PACKETS = mobile ? 6 : 14;
  const chainPackets = new THREE.InstancedMesh(pulseGeo, pulseMat.clone(), CHAIN_PACKETS);
  scene.add(chainPackets);

  // ---- sector 5: lab monoliths (real MODULES data bound by journey.js) ----
  await frame();
  const labGroup = new THREE.Group();
  labGroup.position.set(0, 0, -290);
  scene.add(labGroup);
  const labMeshes = [];
  const monoGeo = new THREE.BoxGeometry(3.4, 5.2, 3.4);
  const moduleNames = Array.isArray(opts.modules) ? opts.modules : [];
  for (let i = 0; i < 10; i++) {
    const col = i % 5, row = (i / 5) | 0;
    const mat = new THREE.MeshStandardMaterial({ color: 0x0b1624, roughness: 0.3, metalness: 0.8, emissive: 0x000000 });
    const m = new THREE.Mesh(monoGeo, mat);
    m.position.set((col - 2) * 7.4, -4.2, row === 0 ? 4 : -5);
    m.userData = { kind: 'lab', index: i };
    const strip = new THREE.Mesh(
      new THREE.BoxGeometry(3.5, 0.16, 3.5),
      new THREE.MeshBasicMaterial({ color: 0x00d9ff, transparent: true, opacity: 0.85, blending: THREE.AdditiveBlending, depthWrite: false })
    );
    strip.position.y = 2.68;
    m.add(strip);
    // front dossier screen: module name + status rows, readable on approach
    const screen = new THREE.Mesh(
      new THREE.PlaneGeometry(2.7, 3.4),
      new THREE.MeshBasicMaterial({ map: detail.screenTexture(
        moduleNames[i] || `LAB-${String(i + 1).padStart(2, '0')}`,
        ['TARGET // ARMED', 'SEC LOW·MED·HIGH', 'FLAG{ ···· }', 'SOLVABLE — 04 TIERS'],
      ), transparent: false })
    );
    screen.position.set(0, 0.2, 1.72);
    m.add(screen);
    labGroup.add(m);
    pickables.push(m);
    labMeshes.push(m);
  }
  // plinths grounding each monolith to the floor (one instanced draw)
  const plinthGeo = new THREE.BoxGeometry(4.4, 1.2, 4.4);
  const plinthMat = new THREE.MeshStandardMaterial({ color: 0x0a141f, roughness: 0.5, metalness: 0.8 });
  const plinths = new THREE.InstancedMesh(plinthGeo, plinthMat, 10);
  for (let i = 0; i < 10; i++) {
    const col = i % 5, row = (i / 5) | 0;
    dummy.position.set((col - 2) * 7.4, -7.4, (row === 0 ? 4 : -5) - 290);
    dummy.scale.set(1, 1, 1);
    dummy.rotation.set(0, 0, 0);
    dummy.updateMatrix();
    plinths.setMatrixAt(i, dummy.matrix);
  }
  scene.add(plinths);

  // ---- sector 6: relay pylons (a visual beat for the transitional leg) ----
  const pylonGeo = new THREE.BoxGeometry(1.2, 14, 1.2);
  const pylonMat = new THREE.MeshStandardMaterial({ color: 0x0c1826, roughness: 0.4, metalness: 0.85 });
  const pylonPos = [[-17, -305], [17, -312], [-17, -320], [17, -328], [-17, -335], [17, -342]];
  const pylons = new THREE.InstancedMesh(pylonGeo, pylonMat, pylonPos.length);
  const tipGeo = new THREE.SphereGeometry(0.32, 12, 12);
  const tipMat = new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.95, blending: THREE.AdditiveBlending, depthWrite: false });
  const tips = new THREE.InstancedMesh(tipGeo, tipMat, pylonPos.length);
  pylonPos.forEach(([px, pz], i) => {
    dummy.position.set(px, -1, pz);
    dummy.scale.set(1, 1, 1);
    dummy.rotation.set(0, 0, 0);
    dummy.updateMatrix();
    pylons.setMatrixAt(i, dummy.matrix);
    dummy.position.set(px, 6.3, pz);
    dummy.updateMatrix();
    tips.setMatrixAt(i, dummy.matrix);
    tips.setColorAt(i, new THREE.Color(i % 2 === 0 ? 0x00d9ff : 0x39ff88));
  });
  tips.instanceColor.needsUpdate = true;
  scene.add(pylons, tips);
  anim.push((dt, t) => { tipMat.opacity = 0.6 + Math.abs(Math.sin(t * 2.2)) * 0.4; });

  // ---- sector 7: defense streams + alert beacon ----
  await frame();
  const defenseGroup = new THREE.Group();
  defenseGroup.position.set(0, 0, -370);
  scene.add(defenseGroup);
  const streamGeo = new THREE.CylinderGeometry(0.09, 0.09, 34, 6, 1, true);
  const streamMat = new THREE.MeshBasicMaterial({ color: 0x2684ff, transparent: true, opacity: 0.28, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide });
  for (let i = 0; i < (mobile ? 8 : 16); i++) {
    const s = new THREE.Mesh(streamGeo, streamMat);
    s.position.set(-28 + (i % 8) * 8, 8, -((i / 8) | 0) * 10);
    defenseGroup.add(s);
  }
  const beacon = new THREE.Mesh(
    new THREE.SphereGeometry(1.6, 20, 20),
    new THREE.MeshBasicMaterial({ color: 0xff3b4e, transparent: true, opacity: 0.9 })
  );
  beacon.position.set(0, 6, -6);
  beacon.userData = { kind: 'stage', name: 'THREAT SIGNAL' };
  defenseGroup.add(beacon);
  pickables.push(beacon);
  const beaconRing = new THREE.Mesh(
    new THREE.RingGeometry(2.2, 2.5, 48),
    new THREE.MeshBasicMaterial({ color: 0xff3b4e, transparent: true, opacity: 0.4, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, depthWrite: false })
  );
  beaconRing.position.copy(beacon.position);
  defenseGroup.add(beaconRing);
  // sweeping scan plane: a slow translucent sweep across the streams
  const scanPlane = new THREE.Mesh(
    new THREE.PlaneGeometry(64, 30),
    new THREE.MeshBasicMaterial({ color: 0x2684ff, transparent: true, opacity: 0.05, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide })
  );
  scanPlane.rotation.y = Math.PI / 2;
  scanPlane.position.set(0, 8, -370);
  defenseGroup.add(scanPlane);
  // emitter pads under each stream bank + wireframe cage + scan ring on beacon
  const padGeo = new THREE.BoxGeometry(60, 0.3, 3);
  const padMat = new THREE.MeshStandardMaterial({ color: 0x0a141f, roughness: 0.5, metalness: 0.8 });
  for (const pz of [0, -10]) {
    const pad = new THREE.Mesh(padGeo, padMat);
    pad.position.set(0, -7.8, pz);
    defenseGroup.add(pad);
  }
  const cage = new THREE.LineSegments(
    new THREE.EdgesGeometry(new THREE.IcosahedronGeometry(2.7, 1)),
    new THREE.LineBasicMaterial({ color: 0xff3b4e, transparent: true, opacity: 0.5 })
  );
  cage.position.copy(beacon.position);
  defenseGroup.add(cage);
  const scanRing = new THREE.Mesh(
    new THREE.TorusGeometry(3.4, 0.09, 8, 48),
    new THREE.MeshBasicMaterial({ color: 0xff3b4e, transparent: true, opacity: 0.6, blending: THREE.AdditiveBlending, depthWrite: false })
  );
  scanRing.position.copy(beacon.position);
  defenseGroup.add(scanRing);
  anim.push((dt, t) => {
    cage.rotation.y += dt * 0.5;
    scanRing.rotation.x = Math.PI / 2 + Math.sin(t * 0.9) * 0.5;
    scanRing.rotation.z += dt * 0.8;
  });

  // ---- sector 8: terminal pillar ----
  const termPillar = new THREE.Mesh(
    new THREE.BoxGeometry(4, 18, 1.2),
    new THREE.MeshStandardMaterial({ color: 0x0a141f, roughness: 0.35, metalness: 0.85, emissive: 0x06281a, emissiveIntensity: 0.7 })
  );
  termPillar.position.set(0, 1, -450);
  const termEdge = new THREE.LineSegments(
    new THREE.EdgesGeometry(termPillar.geometry),
    new THREE.LineBasicMaterial({ color: 0x39ff88, transparent: true, opacity: 0.85 })
  );
  termEdge.position.copy(termPillar.position);
  scene.add(termPillar, termEdge);
  // scrolling glyph screen wall + side fins + floor pad
  const glyphTex = detail.glyphTexture('#39ff88');
  glyphTex.repeat.set(3, 2);
  const termWall = new THREE.Mesh(
    new THREE.PlaneGeometry(11, 7),
    new THREE.MeshBasicMaterial({ map: glyphTex, transparent: true, opacity: 0.85, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide })
  );
  termWall.position.set(0, 2, -449.2);
  scene.add(termWall);
  anim.push((dt) => detail.setScroll(glyphTex, dt * 0.25));
  const finGeo = new THREE.BoxGeometry(0.5, 12, 2.4);
  const finMat = new THREE.MeshStandardMaterial({ color: 0x0a141f, roughness: 0.4, metalness: 0.85 });
  for (const fx of [-3.2, 3.2]) {
    const fin = new THREE.Mesh(finGeo, finMat);
    fin.position.set(fx, -1, -450);
    scene.add(fin);
  }
  const termPad = new THREE.Mesh(
    new THREE.CircleGeometry(6.5, 48),
    new THREE.MeshBasicMaterial({ color: 0x39ff88, transparent: true, opacity: 0.08, blending: THREE.AdditiveBlending, depthWrite: false })
  );
  termPad.rotation.x = -Math.PI / 2;
  termPad.position.set(0, -7.9, -450);
  scene.add(termPad);
  const holoQuads = [];
  for (let i = 0; i < (mobile ? 6 : 12); i++) {
    const q = new THREE.Mesh(
      new THREE.PlaneGeometry(1.6 + rand() * 2.4, 0.9),
      new THREE.MeshBasicMaterial({ color: rand() > 0.5 ? 0x00d9ff : 0x39ff88, transparent: true, opacity: 0.28, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide })
    );
    q.position.set((rand() - 0.5) * 16, -4 + rand() * 14, -450 + (rand() - 0.5) * 8);
    q.rotation.y = (rand() - 0.5) * 1.2;
    scene.add(q);
    holoQuads.push({ mesh: q, phase: rand() * Math.PI * 2 });
  }

  // ---- sector 9: finale gate ----
  await frame();
  const gate = new THREE.Mesh(
    new THREE.TorusGeometry(15, 0.55, 14, 90),
    new THREE.MeshBasicMaterial({ color: 0x00d9ff, transparent: true, opacity: 0.75, blending: THREE.AdditiveBlending, depthWrite: false })
  );
  gate.position.set(0, 6, -535);
  const gateCore = new THREE.Mesh(
    new THREE.SphereGeometry(3.2, 24, 24),
    new THREE.MeshBasicMaterial({ color: 0x39ff88, transparent: true, opacity: 0.35, blending: THREE.AdditiveBlending, depthWrite: false })
  );
  gateCore.position.copy(gate.position);
  scene.add(gate, gateCore);
  // rotating energy swirl filling the gate mouth
  const swirl = new THREE.Mesh(
    new THREE.PlaneGeometry(24, 24),
    new THREE.MeshBasicMaterial({ map: detail.swirlTexture('#00d9ff'), transparent: true, opacity: 0.5, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide })
  );
  swirl.position.set(0, 6, -535.5);
  scene.add(swirl);
  anim.push((dt) => { swirl.rotation.z += dt * 0.12; });
  // chase arcs: three phased instanced rings riding the torus
  const ARC_N = mobile ? 12 : 24;
  const arcGeo = new THREE.BoxGeometry(1.5, 0.5, 0.5);
  const arcMeshes = [];
  for (let p = 0; p < 3; p++) {
    const am = new THREE.MeshBasicMaterial({ color: p === 1 ? 0x39ff88 : 0x00d9ff, transparent: true, opacity: 0.9, blending: THREE.AdditiveBlending, depthWrite: false });
    const inst = new THREE.InstancedMesh(arcGeo, am, ARC_N);
    for (let k = 0; k < ARC_N; k++) {
      const a = ((k * 3 + p) / (ARC_N * 3)) * Math.PI * 2;
      dummy.position.set(Math.cos(a) * 15, 6 + Math.sin(a) * 15, -535);
      dummy.scale.set(1, 1, 1);
      dummy.rotation.set(0, 0, a + Math.PI / 2);
      dummy.updateMatrix();
      inst.setMatrixAt(k, dummy.matrix);
    }
    scene.add(inst);
    arcMeshes.push(am);
  }
  anim.push((dt, t) => {
    arcMeshes.forEach((m, p) => { m.opacity = 0.45 + Math.abs(Math.sin(t * 1.6 + (p * Math.PI * 2) / 3)) * 0.5; });
  });
  // capture flash: expanding ring at the final chain pillar on completion
  const lastStage = CHAIN[CHAIN.length - 1];
  const flashRing = new THREE.Mesh(
    new THREE.RingGeometry(2, 2.5, 48),
    new THREE.MeshBasicMaterial({ color: 0x39ff88, transparent: true, opacity: 0, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, depthWrite: false })
  );
  flashRing.rotation.x = -Math.PI / 2;
  flashRing.position.set(lastStage.x, -7.8, lastStage.z);
  scene.add(flashRing);

  // distant silhouettes for depth
  const silGeo = new THREE.BoxGeometry(10, 40, 10);
  const silMat = new THREE.MeshBasicMaterial({ color: 0x050b14 });
  for (let i = 0; i < 14; i++) {
    const s = new THREE.Mesh(silGeo, silMat);
    s.position.set((i % 2 === 0 ? -1 : 1) * (70 + rand() * 90), 8, -40 - rand() * 480);
    scene.add(s);
  }

  // Corridor sculpt: waypoint 4 sits at x=8 (between chain pillars) so the
  // surface→chain leg swings wide of the network graph instead of threading
  // node spheres and pillar bodies — near-misses only, no flythroughs.
  const WP_X = SECTORS.map((z, i) => (i === 4 ? 8 : Math.sin(i * 0.9) * 7));
  const waypoints = SECTORS.map((z, i) => {
    // finale pull-back: rise and widen for the reveal
    const rise = i >= 6 ? (i - 5) * 3.2 : 0;
    return {
      pos: new THREE.Vector3(WP_X[i] + Math.sin(i * 0.9) * rise * 0.8, 2.6 + (i % 3) * 0.5 + rise, z),
      look: new THREE.Vector3(Math.sin(i * 0.9 + 0.6) * 4, 3.2 + rise * 0.55, z - 42),
    };
  });
  let journeyF = 0;
  let journeyTarget = 0;
  const smooth = (t) => t * t * (3 - 2 * t);

  function applyJourney(f) {
    const c = Math.max(0, Math.min(waypoints.length - 1.001, f));
    const i = Math.floor(c);
    const t = smooth(c - i);
    const a = waypoints[i], b = waypoints[Math.min(i + 1, waypoints.length - 1)];
    camera.position.lerpVectors(a.pos, b.pos, t);
    const look = new THREE.Vector3().lerpVectors(a.look, b.look, t);
    camera.lookAt(look);
    // banking: roll into lateral motion for a handheld chase feel
    const vx = camera.position.x - lastCamX;
    lastCamX = camera.position.x;
    bank += (THREE.MathUtils.clamp(-vx * 0.12, -0.06, 0.06) - bank) * 0.08;
    camera.rotateZ(bank);
    // labels too close to the lens fade out (runs even when frozen so
    // reduced-motion snaps never leave a stale faded tag behind)
    for (const ft of fadeTags) {
      ft.sp.getWorldPosition(_tv);
      ft.sp.material.opacity = ft.base * THREE.MathUtils.smoothstep(camera.position.distanceTo(_tv), 5, 11);
    }
    camLight.position.set(camera.position.x, camera.position.y + 4, camera.position.z - 6);
    // practicals travel with the camera: cyan key ahead, green kicker behind
    secCyan.position.set(camera.position.x + 6, camera.position.y + 8, camera.position.z - 26);
    secGreen.position.set(camera.position.x - 8, camera.position.y + 2, camera.position.z + 14);
    // fog grade follows depth
    const gi = Math.max(0, Math.min(FOG_GRADE.length - 2, Math.floor(c)));
    _fogA.copy(FOG_GRADE[gi]).lerp(FOG_GRADE[gi + 1], c - gi);
    scene.fog.color.copy(_fogA);
    renderer.setClearColor(_fogA, 1);
    // finale gate brightens on approach
    const g = smooth(Math.max(0, Math.min(1, (c - 7.4) / 1.4)));
    gate.material.opacity = 0.45 + 0.4 * g;
  }

  function resize() {
    const w = canvas.clientWidth || window.innerWidth;
    const h = canvas.clientHeight || window.innerHeight;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    if (post) post.resize();
  }
  window.addEventListener('resize', resize);
  // When quality is low, render on demand: scroll/mouse/touch/wheel.
  const triggerRender = () => { if (qualityLow) renderNeeded = true; };
  window.addEventListener('scroll', triggerRender, { passive: true });
  window.addEventListener('mousemove', triggerRender, { passive: true });
  window.addEventListener('touchmove', triggerRender, { passive: true });
  window.addEventListener('wheel', triggerRender, { passive: true });
  resize();

  const raycaster = new THREE.Raycaster();
  function pick(clientX, clientY) {
    const r = canvas.getBoundingClientRect();
    const nx = ((clientX - r.left) / r.width) * 2 - 1;
    const ny = -((clientY - r.top) / r.height) * 2 + 1;
    raycaster.setFromCamera({ x: nx, y: ny }, camera);
    const hits = raycaster.intersectObjects(pickables, false);
    return hits.length ? hits[0].object : null;
  }

  let qualityLow = false;
  let lastFrameTime = 0;
  let renderNeeded = true;

  function tick(now) {
    if (!running) return;
    rafId = requestAnimationFrame(tick);
    // When quality is low, only render on demand (scroll/mouse) —
    // the scene is too complex for this GPU and continuous rendering
    // blocks the main thread (~2.4s/4s measured).
    if (qualityLow && !renderNeeded) return;
    renderNeeded = false;
    lastFrameTime = now;
    const dt = Math.min(clock.getDelta(), 0.05);
    const t = frozen ? 0 : clock.elapsedTime;

    // eased camera toward target
    journeyF += (journeyTarget - journeyF) * (frozen ? 1 : Math.min(1, dt * 3.2));
    if (Math.abs(journeyTarget - journeyF) < 0.0005) journeyF = journeyTarget;
    applyJourney(journeyF);
    if (!frozen) {
      camera.position.y += Math.sin(t * 0.5) * 0.0035;
      camera.position.x += Math.sin(t * 1.31) * 0.02 * shakeAmp;
      camera.rotation.z += Math.sin(t * 1.7) * 0.0006 * shakeAmp;
    }
    // FOV punch: kicked on chapter change, then eases back to base.
    if (fovKick > 0.001) {
      fovKick = Math.max(0, fovKick - dt * 1.4);
      const fov = 60 + fovKick * 8;
      if (Math.abs(fov - lastFov) > 0.01) {
        camera.fov = fov;
        camera.updateProjectionMatrix();
        lastFov = fov;
      }
    }

    // boot wake-up: the core machine powers on with the journey
    coreWire.rotation.y = t * 0.12;
    coreWire.rotation.x = Math.sin(t * 0.2) * 0.15;
    coreGlow.material.opacity = 0.1 + bootLevel * 0.14 + (frozen ? 0 : Math.sin(t * 2) * 0.02);
    heartMat.emissiveIntensity = bootLevel * 1.6;
    heartHalo.material.opacity = bootLevel * (0.3 + (frozen ? 0 : Math.sin(t * 2.2) * 0.06));
    rigLight.intensity = bootLevel * 80;
    beam.material.opacity = bootLevel * 0.16;
    for (const r of rigRings) {
      r.material.opacity = bootLevel * 0.5;
      if (!frozen) r.rotation.z += dt * r.userData.speed;
    }
    bootRings.forEach((r, i) => {
      const ph = frozen ? 0 : (t * 0.35 + i / 3) % 1;
      const s = 0.7 + ph * 0.9;
      r.scale.set(s, s, 1);
      r.material.opacity = (1 - ph) * 0.32 * Math.max(bootLevel, 0.15);
    });

    // link pulses
    for (let i = 0; i < PULSES; i++) {
      const st = pulseState[i];
      if (!frozen) {
        st.t += dt * st.speed;
        if (st.t > 1) { st.t = 0; st.link = (rand() * NET_LINKS.length) | 0; }
      }
      const va = nodeById[NET_LINKS[st.link][0]], vb = nodeById[NET_LINKS[st.link][1]];
      dummy.position.lerpVectors(va, vb, st.t);
      dummy.scale.set(1, 1, 1);
      dummy.rotation.set(0, 0, 0);
      dummy.updateMatrix();
      pulses.setMatrixAt(i, dummy.matrix);
    }
    pulses.instanceMatrix.needsUpdate = true;

    // chain packets ride only the lit portion
    for (let i = 0; i < CHAIN_PACKETS; i++) {
      const span = Math.max(chainLit, 0.001);
      const u = ((frozen ? 0.5 : t * 0.12) + i / CHAIN_PACKETS) % 1 * span;
      const pt = chainCurve.getPointAt(Math.min(u, 1));
      dummy.position.copy(pt);
      dummy.scale.setScalar(0.9);
      dummy.rotation.set(0, 0, 0);
      dummy.updateMatrix();
      chainPackets.setMatrixAt(i, dummy.matrix);
    }
    chainPackets.instanceMatrix.needsUpdate = true;

    // defense scan sweep
    if (!frozen) {
      const sz = -360 - ((t * 7) % 26);
      scanPlane.position.z = sz;
      scanPlane.material.opacity = 0.04 + 0.02 * Math.sin(t * 0.8);
    }
    // beacon + gate pulse
    const pulse = frozen ? 0.7 : 0.55 + Math.sin(t * 2.4) * 0.35;
    beacon.material.opacity = pulse;
    const bs = 1 + (frozen ? 0 : Math.sin(t * 2.4) * 0.08);
    beaconRing.scale.set(bs, bs, 1);
    gate.rotation.z = frozen ? 0 : t * 0.05;
    gateCore.material.opacity = 0.3 + (frozen ? 0 : Math.sin(t * 1.4) * 0.08);
    // capture flash: expanding ring while the chain reads complete
    if (!frozen && chainLit >= 0.999) {
      const fp = (t * 0.7) % 1;
      const fs = 1 + fp * 3.2;
      flashRing.scale.set(fs, fs, 1);
      flashRing.material.opacity = (1 - fp) * 0.6;
    } else {
      flashRing.material.opacity = 0;
    }

    // hologram flicker
    for (const h of holoQuads) {
      h.mesh.material.opacity = frozen ? 0.28 : 0.2 + Math.abs(Math.sin(t * 1.7 + h.phase)) * 0.16;
    }
    dust.rotation.y = frozen ? 0 : t * 0.004;

    // procedural detail: scrolling chase lights + registered animators
    if (!frozen) {
      detail.tick(dt);
      for (const fn of anim) fn(dt, t);
    }

    renderer.info.reset();
    if (post) post.render();
    else renderer.render(scene, camera);
  }
  tick();

  return {
    setJourney(f) { journeyTarget = Math.max(0, Math.min(waypoints.length - 1, f)); if (frozen) { journeyF = journeyTarget; } },
    setBootLevel(v) { bootLevel = Math.max(0, Math.min(1, v)); },
    setChainLit(frac) {
      chainLit = Math.max(0, Math.min(1, frac));
      stageMeshes.forEach((s, i) => {
        const lit = i / Math.max(stageMeshes.length - 1, 1) <= frac + 0.001;
        s.mesh.material.emissive.setHex(lit ? 0x0d5c2f : 0x000000);
        s.ring.material.opacity = lit ? 0.55 : 0.12;
        s.ring.material.color.setHex(lit ? 0x39ff88 : 0x2684ff);
        s.cap.material.emissive.setHex(lit ? 0x39ff88 : 0x000000);
        s.cap.material.emissiveIntensity = lit ? 1.4 : 0;
        s.cone.material.opacity = lit ? 0.1 : 0;
      });
    },
    setLabGlow(index, on) {
      const m = labMeshes[index];
      if (!m) return;
      m.material.emissive.setHex(on ? 0x0a3d55 : 0x000000);
    },
    pick,
    kickFov() { fovKick = 1; },
    info() { return { calls: renderer.info.render.calls, tris: renderer.info.render.triangles, journeyF, journeyTarget }; },
    debugScene: scene,    focusLab(index, on = true) {
      this.setLabGlow(index, on);
      fovKick = Math.max(fovKick, 0.55);
    },
    setQuality(q) {
      qualityLow = q === 'low';
      renderNeeded = true; // render at least one frame at the new quality
      shakeAmp = q === 'low' ? 0 : 1;
      if (post) post.setQuality(q);
    },
    setFrozen(v) { frozen = !!v; api.frozen = frozen; },
    resize,
    dispose() {
      running = false;
      cancelAnimationFrame(rafId);
      window.removeEventListener('resize', resize);
      scene.traverse((o) => {
        if (o.geometry) o.geometry.dispose();
        if (o.material) (Array.isArray(o.material) ? o.material : [o.material]).forEach((m) => m.dispose());
      });
      renderer.dispose();
      detail.dispose();
      if (post) post.dispose();
    },
  };
}

export { NET_NODES, CHAIN_STAGES };
