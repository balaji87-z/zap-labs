// ZAP-LABS landing detail kit: procedural richness without external assets.
// - PMREM environment map from a tiny synthetic room (PBR payoff, ~20 lines)
// - CanvasTexture helpers: labels, terminal screens, hazard stripes
// - Chase-light registry: scrolling stripe textures animated in the tick
// No .glb, no HDRIs, no downloads — same self-hosted story as the scene.
import * as THREE from 'three';

const MONO = '"JetBrains Mono", ui-monospace, monospace';

function canvas(w, h) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return [c, c.getContext('2d')];
}

export function createDetailKit(renderer, scene) {
  // ---- synthetic room -> environment map for all StandardMaterials ----
  const pmrem = new THREE.PMREMGenerator(renderer);
  const room = new THREE.Scene();
  const shellGeo = new THREE.SphereGeometry(50, 16, 12);
  const shellColors = [];
  const pos = shellGeo.getAttribute('position');
  const top = new THREE.Color(0x1c4a5e);
  const mid = new THREE.Color(0x0a1a26);
  const bot = new THREE.Color(0x020507);
  const tmp = new THREE.Color();
  for (let i = 0; i < pos.count; i++) {
    const y = pos.getY(i) / 50;
    if (y > 0.25) tmp.copy(mid).lerp(top, Math.min(1, (y - 0.25) * 1.6));
    else tmp.copy(mid).lerp(bot, Math.min(1, -y * 2.2));
    shellColors.push(tmp.r, tmp.g, tmp.b);
  }
  shellGeo.setAttribute('color', new THREE.Float32BufferAttribute(shellColors, 3));
  room.add(new THREE.Mesh(shellGeo, new THREE.MeshBasicMaterial({ side: THREE.BackSide, vertexColors: true })));
  // practical cards: cyan key overhead, green kicker, warm floor bounce
  const card = (w, h, color, x, y, z) => {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ color }));
    m.position.set(x, y, z);
    m.lookAt(0, 0, 0);
    room.add(m);
  };
  card(30, 12, new THREE.Color(4, 7, 9), 0, 34, 0);
  card(14, 20, new THREE.Color(0.2, 2.2, 1.4), -30, 6, 8);
  card(20, 6, new THREE.Color(1.2, 0.5, 0.12), 12, -20, -10);
  const envTex = pmrem.fromScene(room, 0.04).texture;
  scene.environment = envTex;
  pmrem.dispose();

  const chasers = [];

  function stripeTexture(c1 = '#00d9ff', c2 = 'rgba(0,0,0,0)') {
    const [c, g] = canvas(128, 32);
    g.fillStyle = c2;
    g.fillRect(0, 0, 128, 32);
    g.fillStyle = c1;
    for (let x = -32; x < 160; x += 32) {
      g.beginPath();
      g.moveTo(x, 32);
      g.lineTo(x + 16, 0);
      g.lineTo(x + 28, 0);
      g.lineTo(x + 12, 32);
      g.closePath();
      g.fill();
    }
    const t = new THREE.CanvasTexture(c);
    t.wrapS = THREE.RepeatWrapping;
    t.anisotropy = 4;
    return t;
  }

  function labelTexture(text, color = '#9fd8ff', size = 30) {
    const [c, g] = canvas(512, 96);
    g.font = `600 ${size}px ${MONO}`;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.shadowColor = color;
    g.shadowBlur = 14;
    g.fillStyle = color;
    g.fillText(text, 256, 50);
    const t = new THREE.CanvasTexture(c);
    t.anisotropy = 4;
    return t;
  }

  function screenTexture(title, rows, accent = '#00d9ff') {
    const [c, g] = canvas(256, 320);
    g.fillStyle = '#04101a';
    g.fillRect(0, 0, 256, 320);
    g.fillStyle = accent;
    g.fillRect(0, 0, 256, 4);
    g.font = `700 22px ${MONO}`;
    g.fillStyle = '#ffffff';
    g.fillText(title.slice(0, 14), 16, 40);
    g.font = `400 15px ${MONO}`;
    rows.slice(0, 12).forEach((row, i) => {
      g.fillStyle = i % 3 === 2 ? accent : 'rgba(159,216,255,0.75)';
      g.fillText(String(row).slice(0, 24), 16, 76 + i * 20);
    });
    // scanlines
    g.fillStyle = 'rgba(0,0,0,0.28)';
    for (let y = 0; y < 320; y += 4) g.fillRect(0, y, 256, 1);
    const t = new THREE.CanvasTexture(c);
    t.anisotropy = 4;
    return t;
  }

  function glyphTexture(color = '#39ff88') {
    // dense falling-glyph wall for the terminal pillar; scrolled via offset
    const [c, g] = canvas(256, 256);
    g.fillStyle = '#020a08';
    g.fillRect(0, 0, 256, 256);
    g.font = `400 14px ${MONO}`;
    let s = 987654321;
    const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647;
    const glyphs = '01<>/#=+*:.░▒▓█';
    for (let y = 8; y < 256; y += 16) {
      for (let x = 4; x < 256; x += 12) {
        g.fillStyle = rnd() > 0.82 ? color : 'rgba(57,255,136,0.22)';
        g.fillText(glyphs[(rnd() * glyphs.length) | 0], x, y);
      }
    }
    const t = new THREE.CanvasTexture(c);
    t.wrapS = THREE.RepeatWrapping;
    t.wrapT = THREE.RepeatWrapping;
    return t;
  }

  function swirlTexture(color = '#00d9ff') {
    const [c, g] = canvas(256, 256);
    g.translate(128, 128);
    for (let i = 0; i < 46; i++) {
      const a = (i / 46) * Math.PI * 2;
      const r = 20 + (i / 46) * 100;
      g.save();
      g.rotate(a);
      g.strokeStyle = color;
      g.globalAlpha = 0.12 + (i / 46) * 0.5;
      g.lineWidth = 1 + (i / 46) * 3;
      g.beginPath();
      g.arc(0, 0, r, 0, 1.1);
      g.stroke();
      g.restore();
    }
    const t = new THREE.CanvasTexture(c);
    return t;
  }

  return {
    stripeTexture,
    labelTexture,
    screenTexture,
    glyphTexture,
    swirlTexture,
    // scrolling overlay: returns a MeshBasicMaterial whose map drifts
    chaser(tex, speed = 0.6, color = 0xffffff, opacity = 0.9) {
      const t = tex.clone();
      t.needsUpdate = true;
      t.wrapS = THREE.RepeatWrapping;
      chasers.push({ tex: t, speed });
      return new THREE.MeshBasicMaterial({ map: t, color, transparent: true, opacity,
        blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide });
    },
    labelSprite(text, color, height = 1.6) {
      const tex = labelTexture(text, color);
      const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false }));
      sp.scale.set(height * (512 / 96), height, 1);
      return sp;
    },
    tick(dt) {
      for (const c of chasers) {
        c.tex.offset.x = (c.tex.offset.x + dt * c.speed) % 1;
      }
    },
    setScroll(tex, dy) {
      tex.offset.y = (tex.offset.y + dy) % 1;
    },
    dispose() {
      envTex.dispose();
      for (const c of chasers) c.tex.dispose();
      chasers.length = 0;
    },
  };
}
