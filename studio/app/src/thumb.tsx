// Design JSONB → miniature schematic thumbnail. Renders placed components as
// pads/chips and nets as copper polylines. Empty designs get a deterministic
// trace motif seeded from the project id, so cards never look blank.
import { hashString } from './util';
import type { ReactElement } from 'react';

const W = 120;
const H = 76;
const PAD = 10;

function mapPoints(comps: any[]) {
  const xs = comps.map((c) => Number(c.x) || 0);
  const ys = comps.map((c) => Number(c.y) || 0);
  const minX = Math.min(...xs); const maxX = Math.max(...xs);
  const minY = Math.min(...ys); const maxY = Math.max(...ys);
  const spanX = maxX - minX;
  const spanY = maxY - minY;
  const s = (x: number, y: number) => ({
    // No spread (single part, or a col/row of identical coords) → center it.
    x: spanX < 1 ? W / 2 : PAD + ((x - minX) / spanX) * (W - PAD * 2),
    y: spanY < 1 ? H / 2 : PAD + ((y - minY) / spanY) * (H - PAD * 2),
  });
  const byId = new Map(comps.map((c) => [c.id, c]));
  return { s, byId };
}

export default function DesignThumb({ design, seed }: { design?: any; seed: string }) {
  const comps = Array.isArray(design?.components) ? design.components : [];
  const nets = Array.isArray(design?.nets) ? design.nets : [];

  let inner: ReactElement | ReactElement[];
  if (comps.length) {
    const { s, byId } = mapPoints(comps);
    const netLines = nets.flatMap((n: any, i: number) => {
      const pts = (Array.isArray(n?.connections) ? n.connections : [])
        .map((c: any) => byId.get(c?.componentId))
        .filter(Boolean)
        .map((c: any) => s(Number(c.x) || 0, Number(c.y) || 0));
      const d: ReactElement[] = [];
      for (let k = 1; k < pts.length; k++) {
        d.push(
          <line
            key={`n${i}-${k}`}
            x1={pts[k - 1].x} y1={pts[k - 1].y} x2={pts[k].x} y2={pts[k].y}
            className="thumb-net"
          />,
        );
      }
      return d;
    });
    inner = (
      <>
        {netLines}
        {comps.map((c: any, i: number) => {
          const p = s(Number(c.x) || 0, Number(c.y) || 0);
          return <rect key={i} x={p.x - 5} y={p.y - 4} width="10" height="8" rx="2" className="thumb-comp" />;
        })}
      </>
    );
  } else {
    // Deterministic trace motif: three copper runs spread down the sheet with
    // hash-seeded bends. Rows stay in the slice-safe band (y ≈20–54 + pad r):
    // the tpl (120/60) and workspace (120/54) sheets center-crop the 120/76
    // viewBox via preserveAspectRatio="slice".
    const h = hashString(seed);
    const bends = [0, 1, 2].map((i) => PAD + 10 + i * 14 + ((h >> (i * 5)) % 7));
    inner = bends.map((bendY, i) => (
      <g key={i} className="thumb-empty-run">
        <circle cx={PAD - 3} cy={bendY} r="2.2" className="thumb-pad" />
        <path d={`M ${PAD - 3} ${bendY} H ${60 + ((h >> (i * 7)) % 14)} L ${W - PAD + 3} ${bendY + ((h >> (i * 3)) % 9) - 4}`} className="thumb-net" />
        <circle cx={W - PAD + 3} cy={bendY + ((h >> (i * 3)) % 9) - 4} r="2.2" className="thumb-pad" />
      </g>
    ));
  }

  return (
    <svg className="thumb" viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Design preview" preserveAspectRatio="xMidYMid slice">
      {inner}
    </svg>
  );
}
