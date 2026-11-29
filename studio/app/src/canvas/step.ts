// STEP writer (P18): the solids of solid.ts as an ISO 10303-21 file, schema
// AP214 (AUTOMOTIVE_DESIGN), one MANIFOLD_SOLID_BREP per solid in a single
// product, millimetres. The geometry is exact: planes for flat faces, true
// cylindrical surfaces and circles for the mounting holes and round bodies,
// and for the arcs of a board whose outline has rounded corners or a round
// edge: each arc of the outline is one cylindrical face between two arcs of
// circle. Nothing is faceted.
//
// Topology rules this file keeps, because a B-rep reader rejects a shell that
// breaks them: every face's loops run counter-clockwise seen from outside the
// solid (holes in a face clockwise); every edge is used exactly twice in a
// shell, once in each direction; a cylindrical face is one face whose loop
// crosses its seam twice, up and down. The cylinder under an arc of the
// outline has its seam put at one end of the arc, so that face lies on one
// side of it.

import type { Solid } from './solid.ts';

const num = (v: number): string => {
  let s = String(Number(v.toFixed(9)) + 0);
  if (/e/i.test(s)) s = v.toFixed(9).replace(/0+$/, '');
  return /\./.test(s) ? s : `${s}.`;
};
const str = (s: string): string => `'${String(s).replace(/[^\x20-\x7E]/g, '?').replace(/'/g, "''")}'`;

type V3 = [number, number, number];

export function stepOf(solids: Solid[], name: string, timestamp = '1970-01-01T00:00:00'): string {
  const lines: string[] = [];
  const add = (text: string): string => { lines.push(text); return `#${lines.length}`; };

  const point = (p: V3) => add(`CARTESIAN_POINT('',(${p.map(num).join(',')}))`);
  const dir = (d: V3) => add(`DIRECTION('',(${d.map(num).join(',')}))`);
  const axis = (o: V3, z: V3, x: V3) => add(`AXIS2_PLACEMENT_3D('',${point(o)},${dir(z)},${dir(x)})`);
  const vertex = (p: V3) => add(`VERTEX_POINT('',${point(p)})`);
  const lineEdge = (a: string, b: string, pa: V3, pb: V3): string => {
    const d: V3 = [pb[0] - pa[0], pb[1] - pa[1], pb[2] - pa[2]];
    const len = Math.hypot(d[0], d[1], d[2]);
    const line = add(`LINE('',${point(pa)},${add(`VECTOR('',${dir([d[0] / len, d[1] / len, d[2] / len])},${num(len)})`)})`);
    return add(`EDGE_CURVE('',${a},${b},${line},.T.)`);
  };
  // A full circle about +z through its one vertex, which sits on the +x side.
  const circleEdge = (v: string, c: V3, r: number): string =>
    add(`EDGE_CURVE('',${v},${v},${add(`CIRCLE('',${axis(c, [0, 0, 1], [1, 0, 0])},${num(r)})`)},.T.)`);
  const loop = (edges: Array<[string, boolean]>): string =>
    add(`EDGE_LOOP('',(${edges.map(([e, fwd]) => add(`ORIENTED_EDGE('',*,*,${e},${fwd ? '.T.' : '.F.'})`)).join(',')}))`);
  const face = (outer: string, inner: string[], surface: string, same: boolean): string => {
    const bounds = [add(`FACE_OUTER_BOUND('',${outer},.T.)`), ...inner.map((l) => add(`FACE_BOUND('',${l},.T.)`))];
    return add(`ADVANCED_FACE('',(${bounds.join(',')}),${surface},${same ? '.T.' : '.F.'})`);
  };
  const plane = (o: V3, z: V3, x: V3) => add(`PLANE('',${axis(o, z, x)})`);

  /** A round wall between z0 and z1: its two circles, and the face (outward for a body, inward for a hole). */
  const roundWall = (cx: number, cy: number, r: number, z0: number, z1: number, hole: boolean) => {
    const pb: V3 = [cx + r, cy, z0];
    const pt: V3 = [cx + r, cy, z1];
    const vb = vertex(pb);
    const vt = vertex(pt);
    const bottom = circleEdge(vb, [cx, cy, z0], r);
    const top = circleEdge(vt, [cx, cy, z1], r);
    const seam = lineEdge(vb, vt, pb, pt);
    const surface = add(`CYLINDRICAL_SURFACE('',${axis([cx, cy, z0], [0, 0, 1], [1, 0, 0])},${num(r)})`);
    const wall = hole
      ? face(loop([[bottom, false], [seam, true], [top, true], [seam, false]]), [], surface, false)
      : face(loop([[bottom, true], [seam, true], [top, false], [seam, false]]), [], surface, true);
    return { bottom, top, wall };
  };

  /** An arc of circle about +z from a to b. Returns the edge and whether it runs a to b (a clockwise arc is stored the other way round, as the circle runs). */
  const arcEdge = (va: string, vb: string, pa: V3, pb: V3, c: V3, r: number, ccw: boolean): [string, boolean] => {
    const from = ccw ? pa : pb;
    const circle = add(`CIRCLE('',${axis(c, [0, 0, 1], [(from[0] - c[0]) / r, (from[1] - c[1]) / r, 0])},${num(r)})`);
    return [add(`EDGE_CURVE('',${ccw ? va : vb},${ccw ? vb : va},${circle},.T.)`), ccw];
  };

  const breps: string[] = [];
  for (const s of solids) {
    const faces: string[] = [];
    if (s.kind === 'cylinder') {
      const w = roundWall(s.x, s.y, s.r, s.z0, s.z1, false);
      faces.push(
        w.wall,
        face(loop([[w.top, true]]), [], plane([s.x, s.y, s.z1], [0, 0, 1], [1, 0, 0]), true),
        face(loop([[w.bottom, false]]), [], plane([s.x, s.y, s.z0], [0, 0, -1], [1, 0, 0]), true),
      );
    } else if (s.kind === 'slab') {
      // A prism over a counter-clockwise loop of lines and arcs.
      const n = s.loop.length;
      const pb = s.loop.map((e): V3 => [e.x0, e.y0, s.z0]);
      const pt = s.loop.map((e): V3 => [e.x0, e.y0, s.z1]);
      const vb = pb.map(vertex);
      const vt = pt.map(vertex);
      const run = (v: string[], p: V3[], z: number) => s.loop.map((e, i): [string, boolean] => {
        const j = (i + 1) % n;
        return e.t === 'line' ? [lineEdge(v[i], v[j], p[i], p[j]), true] : arcEdge(v[i], v[j], p[i], p[j], [e.cx, e.cy, z], e.r, e.ccw);
      });
      const eb = run(vb, pb, s.z0);
      const et = run(vt, pt, s.z1);
      const ev = s.loop.map((_, i) => lineEdge(vb[i], vt[i], pb[i], pt[i]));
      const holes = s.holes.map((h) => roundWall(h.x, h.y, h.r, s.z0, s.z1, true));
      faces.push(
        face(loop(et), holes.map((h) => loop([[h.top, false]])), plane(pt[0], [0, 0, 1], [1, 0, 0]), true),
        face(loop([...eb].reverse().map(([e, fwd]): [string, boolean] => [e, !fwd])), holes.map((h) => loop([[h.bottom, true]])), plane(pb[0], [0, 0, -1], [1, 0, 0]), true),
      );
      s.loop.forEach((e, i) => {
        const j = (i + 1) % n;
        const side = loop([eb[i], [ev[j], true], [et[i][0], !et[i][1]], [ev[i], false]]);
        if (e.t === 'line') {
          const len = Math.hypot(e.x1 - e.x0, e.y1 - e.y0);
          const along: V3 = [(e.x1 - e.x0) / len, (e.y1 - e.y0) / len, 0];
          faces.push(face(side, [], plane(pb[i], [along[1], -along[0], 0], along), true));
        } else {
          // A corner that bulges out faces away from its axis; one that bulges into the board faces it.
          const from = e.ccw ? pb[i] : pb[j];
          const surface = add(`CYLINDRICAL_SURFACE('',${axis([e.cx, e.cy, s.z0], [0, 0, 1], [(from[0] - e.cx) / e.r, (from[1] - e.cy) / e.r, 0])},${num(e.r)})`);
          faces.push(face(side, [], surface, e.ccw));
        }
      });
      for (const h of holes) faces.push(h.wall);
    } else {
      const xy: Array<[number, number]> = [[s.x0, s.y0], [s.x1, s.y0], [s.x1, s.y1], [s.x0, s.y1]];
      const pb = xy.map(([x, y]): V3 => [x, y, s.z0]);
      const pt = xy.map(([x, y]): V3 => [x, y, s.z1]);
      const vb = pb.map(vertex);
      const vt = pt.map(vertex);
      const eb = [0, 1, 2, 3].map((i) => lineEdge(vb[i], vb[(i + 1) % 4], pb[i], pb[(i + 1) % 4]));
      const et = [0, 1, 2, 3].map((i) => lineEdge(vt[i], vt[(i + 1) % 4], pt[i], pt[(i + 1) % 4]));
      const ev = [0, 1, 2, 3].map((i) => lineEdge(vb[i], vt[i], pb[i], pt[i]));
      const holes = s.holes.map((h) => roundWall(h.x, h.y, h.r, s.z0, s.z1, true));
      faces.push(
        face(loop([[et[0], true], [et[1], true], [et[2], true], [et[3], true]]), holes.map((h) => loop([[h.top, false]])),
          plane(pt[0], [0, 0, 1], [1, 0, 0]), true),
        face(loop([[eb[3], false], [eb[2], false], [eb[1], false], [eb[0], false]]), holes.map((h) => loop([[h.bottom, true]])),
          plane(pb[0], [0, 0, -1], [1, 0, 0]), true),
      );
      const normals: V3[] = [[0, -1, 0], [1, 0, 0], [0, 1, 0], [-1, 0, 0]];
      const along: V3[] = [[1, 0, 0], [0, 1, 0], [-1, 0, 0], [0, -1, 0]];
      for (let i = 0; i < 4; i++) {
        const j = (i + 1) % 4;
        faces.push(face(loop([[eb[i], true], [ev[j], true], [et[i], false], [ev[i], false]]), [], plane(pb[i], normals[i], along[i]), true));
      }
      for (const h of holes) faces.push(h.wall);
    }
    breps.push(add(`MANIFOLD_SOLID_BREP(${str(s.name)},${add(`CLOSED_SHELL('',(${faces.join(',')}))`)})`));
  }

  const app = add("APPLICATION_CONTEXT('core data for automotive mechanical design processes')");
  add(`APPLICATION_PROTOCOL_DEFINITION('international standard','automotive_design',2000,${app})`);
  const product = add(`PRODUCT(${str(name)},${str(name)},'',(${add(`PRODUCT_CONTEXT('',${app},'mechanical')`)}))`);
  add(`PRODUCT_RELATED_PRODUCT_CATEGORY('part',$,(${product}))`);
  const formation = add(`PRODUCT_DEFINITION_FORMATION('','',${product})`);
  const definition = add(`PRODUCT_DEFINITION('design','',${formation},${add(`PRODUCT_DEFINITION_CONTEXT('part definition',${app},'design')`)})`);
  const shape = add(`PRODUCT_DEFINITION_SHAPE('','',${definition})`);
  const mm = add('(LENGTH_UNIT() NAMED_UNIT(*) SI_UNIT(.MILLI.,.METRE.))');
  const rad = add('(NAMED_UNIT(*) PLANE_ANGLE_UNIT() SI_UNIT($,.RADIAN.))');
  const sr = add('(NAMED_UNIT(*) SI_UNIT($,.STERADIAN.) SOLID_ANGLE_UNIT())');
  const accuracy = add(`UNCERTAINTY_MEASURE_WITH_UNIT(LENGTH_MEASURE(1.E-07),${mm},'distance_accuracy_value','confusion accuracy')`);
  const context = add(`(GEOMETRIC_REPRESENTATION_CONTEXT(3) GLOBAL_UNCERTAINTY_ASSIGNED_CONTEXT((${accuracy})) GLOBAL_UNIT_ASSIGNED_CONTEXT((${mm},${rad},${sr})) REPRESENTATION_CONTEXT('Context #1','3D Context with UNIT and UNCERTAINTY'))`);
  const origin = axis([0, 0, 0], [0, 0, 1], [1, 0, 0]);
  const rep = add(`ADVANCED_BREP_SHAPE_REPRESENTATION('',(${[origin, ...breps].join(',')}),${context})`);
  add(`SHAPE_DEFINITION_REPRESENTATION(${shape},${rep})`);

  return [
    'ISO-10303-21;',
    'HEADER;',
    "FILE_DESCRIPTION(('ZapLabs Studio board: plate with mounting holes and part body envelopes, millimetres'),'2;1');",
    `FILE_NAME(${str(`${name}.step`)},${str(timestamp)},('ZapLabs Studio'),(''),'ZapLabs Studio P18','ZapLabs Studio','');`,
    "FILE_SCHEMA(('AUTOMOTIVE_DESIGN { 1 0 10303 214 1 1 1 1 }'));",
    'ENDSEC;',
    'DATA;',
    ...lines.map((l, i) => `#${i + 1}=${l};`),
    'ENDSEC;',
    'END-ISO-10303-21;',
    '',
  ].join('\n');
}
