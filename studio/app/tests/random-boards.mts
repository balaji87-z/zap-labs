// Seeded random boards for the router's measured runs (not a test file: the
// tests that use them are pcbroute.test.mts and pcblayers.test.mts).
import type { Design } from '../src/canvas/model.ts';
import { listComps, refdesMap } from '../src/canvas/model.ts';
import { boardOf } from '../src/canvas/pcb.ts';

// A fixed sequence per seed, so a failure names a board that can be built again.
// Even seeds are placed by hand, anywhere, at any quarter turn: parts may collide.
export function randomBoard(seed: number, parts?: { least: number; spread: number }): Design {
  const rng = (from: number) => { let s = from >>> 0; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; }; };
  const kinds = [
    { type: 'resistor', name: 'Resistor', fps: ['0402', '0603', '0805', '1206', 'THT'], pins: ['Pin1', 'Pin2'] },
    { type: 'capacitor', name: 'Capacitor', fps: ['0402', '0603', '0805', '1206', 'THT'], pins: ['Pin1', 'Pin2'] },
    { type: 'led', name: 'LED', fps: ['0603', '0805', 'THT'], pins: ['Anode', 'Cathode'] },
    { type: 'button', name: 'Button', fps: [''], pins: ['Pin1', 'Pin2', 'Pin3', 'Pin4'] },
    { type: 'potentiometer', name: 'Potentiometer', fps: ['THT', 'Panel'], pins: ['Pin1', 'Wiper', 'Pin3'] },
    { type: 'module', name: 'Arduino Uno', fps: [''], pins: ['D2', 'D3', 'D4', 'D5', 'A0', 'A1', 'GND', '5V'] },
    { type: 'generic', name: 'Sensor', fps: [''], pins: ['VCC', 'GND', 'SDA', 'SCL'] },
  ];
  const r = rng(seed);
  const pick = <T,>(list: T[]): T => list[Math.floor(r() * list.length)];
  const components: Design['components'] = [];
  const pins: Array<[string, string]> = [];
  const pcb: Record<string, { x: number; y: number; rot: number }> = {};
  const byHand = seed % 2 === 0;
  // The bound is drawn again before every part, as it always was: the sequence of a seed must not change.
  for (let i = 0; i < (parts?.least ?? 3) + Math.floor(r() * (parts?.spread ?? 14)); i++) {
    const k = pick(kinds);
    components.push({ id: `c${i}`, type: k.type, name: k.name, footprint: pick(k.fps) || undefined, x: i * 100, y: 0 });
    for (const p of k.pins) if (r() < 0.8) pins.push([`c${i}`, p]);
    if (byHand) pcb[`c${i}`] = { x: Math.round(r() * 120) / 2, y: Math.round(r() * 90) / 2, rot: pick([0, 90, 180, 270]) };
  }
  for (let i = pins.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [pins[i], pins[j]] = [pins[j], pins[i]]; }
  const nets: NonNullable<Design['nets']> = [];
  for (let i = 0; i < pins.length;) {
    const len = 1 + Math.floor(r() * 5);
    nets.push({ id: `n${nets.length}`, name: `N${nets.length}`, connections: pins.slice(i, i + len).map(([componentId, pinId]) => ({ componentId, pinId })) });
    i += len;
  }
  const d = { components, nets, ...(byHand ? { pcb } : {}) } as Design;
  if (seed % 3 === 0) d.meta = { rules: { rules: [{ id: 'a', sel: 'net == "N0"', prop: 'width', mm: 0.6 }, { id: 'b', sel: 'net == "N1"', prop: 'clearance', mm: 0.4 }] } };
  return d;
}

/** The same parts packed in rows with `gap` mm between their courtyards. */
export function packed(d: Design, gap: number): Design {
  const b = boardOf(d, refdesMap(listComps(d)));
  const perRow = Math.max(3, Math.ceil(Math.sqrt(b.parts.length)));
  const pcb: Record<string, { x: number; y: number }> = {};
  let x = 0;
  let y = 0;
  let rowH = 0;
  b.parts.forEach((p, n) => {
    const w = p.box.maxX - p.box.minX;
    const h = p.box.maxY - p.box.minY;
    pcb[p.id] = { x: Math.round((x + w / 2) * 2) / 2, y: Math.round((y + h / 2) * 2) / 2 };
    x += w + gap;
    rowH = Math.max(rowH, h);
    if ((n + 1) % perRow === 0) { x = 0; y += rowH + gap; rowH = 0; }
  });
  return { ...d, pcb } as Design;
}

/** The same board with a share of its parts turned over to the bottom, chosen by the seed. */
export function twoSided(d: Design, seed: number, share: number): Design {
  let s = (seed * 2654435761) >>> 0;
  const r = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
  const pcb: Record<string, object> = { ...((d as { pcb?: Record<string, object> }).pcb || {}) };
  for (const c of d.components || []) if (r() < share) pcb[c.id] = { ...(pcb[c.id] || {}), side: 'bottom' };
  return { ...d, pcb } as Design;
}
