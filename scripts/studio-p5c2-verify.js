// P5c-2 acceptance — editor parity: symbol rendering + wire bending.
// Browser: the editor canvas draws shared-core symbols (paths + pin dots),
// nets as pin-routed rounded paths with junctions, wires as spline strands
// that can be selected, bent (drag handle), extended (double-click inserts a
// bend) and trimmed (Alt-click deletes one) — every edit persisted to the
// API.
//
// Offline (scripts/studio-offline-harness.js): the built app over a stand-in
// API, no server, database or credentials.
//   npm run studio:build && node scripts/studio-p5c2-verify.js
const path = require('path');
const { open, tally, sleep } = require('./studio-offline-harness');

const { ok, skip, done } = tally();
const check = (name, cond, detail = '') => ok(cond, `${name}${detail ? ' — ' + detail : ''}`);
const until = async (fn, ms = 12000) => {
  const t0 = Date.now();
  let last;
  while (Date.now() - t0 < ms) {
    try { last = await fn(); } catch { last = undefined; }
    if (last) return last;
    await sleep(150);
  }
  return last;
};


// Horizontal first segment at y=500 → easy screen-coord math via the CTM.
const DESIGN = {
  components: [
    { id: 'c1', type: 'esp32', name: 'U1', x: 220, y: 260, rotation: 0 },
    { id: 'c2', type: 'led', name: 'D1', x: 460, y: 300, rotation: 0 },
    { id: 'c3', type: 'resistor', name: 'R1', x: 340, y: 380, rotation: 0, value: '330Ω' },
  ],
  nets: [
    { id: 'n1', name: 'VCC', connections: [{ componentId: 'c1', pinId: '3V3' }, { componentId: 'c2', pinId: 'Anode' }, { componentId: 'c3', pinId: 'Pin1' }] },
    { id: 'n2', name: 'GND', connections: [{ componentId: 'c1', pinId: 'GND' }, { componentId: 'c3', pinId: 'Pin2' }] },
  ],
  wires: [{ id: 'w1', points: [300, 500, 500, 500, 500, 620] }],
};

(async () => {
  skip('not covered offline: sign-in, and creating and deleting the board (server routes)');
  const h = await open({ design: DESIGN, viewport: { width: 1366, height: 900 } });
  const pg = h.page;
  const lib = await import(path.join(__dirname, '..', 'studio', 'site', 'js', 'viewer', 'schematic.mjs'));
  try {
    await until(() => pg.evaluate(() => !!document.querySelector('.stage-svg .c-sym')), 30000);
    // Let fit() + autosave animations settle: the world→screen CTM must be
    // identical across two polls before pointer math is trustworthy.
    await until(async () => {
      const a = await pg.evaluate(() => {
        const m = document.querySelector('.stage-svg > g').getScreenCTM();
        return [m.a, m.d, m.e, m.f].map((v) => Math.round(v * 100)).join(',');
      });
      await sleep(180);
      const b = await pg.evaluate(() => {
        const m = document.querySelector('.stage-svg > g').getScreenCTM();
        return [m.a, m.d, m.e, m.f].map((v) => Math.round(v * 100)).join(',');
      });
      return a === b ? a : null;
    }, 10000);

    const drawn = await pg.evaluate(() => ({
      syms: document.querySelectorAll('.c-sym').length,
      fills: document.querySelectorAll('.c-sym-fill').length,
      pins: document.querySelectorAll('.c-pin').length,
      netPaths: [...document.querySelectorAll('.c-net')].map((n) => ({ tag: n.tagName, d: n.getAttribute('d') || '' })),
      junctions: document.querySelectorAll('.c-junction').length,
      wireD: (document.querySelector('.c-wire') || {}).getAttribute ? document.querySelector('.c-wire').getAttribute('d') : '',
      refs: [...document.querySelectorAll('.c-part-ref')].map((t) => t.textContent).join(','),
    }));
    // What the shared symbol library draws for these three parts.
    const want = { syms: 0, fills: 0, pins: 0 };
    for (const c of DESIGN.components) {
      const sym = lib.symbolFor(c);
      const paths = (lib.SYMBOLS[sym] || lib.SYMBOLS.generic).paths;
      want.syms += paths.filter((p) => !p.fill).length;
      want.fills += paths.filter((p) => p.fill).length;
      const names = [...new Set(DESIGN.nets.flatMap((n) => n.connections.filter((k) => k.componentId === c.id).map((k) => k.pinId)))];
      want.pins += Object.keys(lib.pinLayout(sym, names)).length;
    }
    check('editor: symbols render as the shared library\'s vectors, with pins',
      want.syms >= 3 && drawn.syms === want.syms && drawn.fills === want.fills && want.fills >= 1 && drawn.pins === want.pins && want.pins >= 6,
      `syms=${drawn.syms} fills=${drawn.fills} pins=${drawn.pins} (library: ${want.syms}/${want.fills}/${want.pins})`);
    check('editor: nets are routed pin-to-pin paths + junction dots',
      drawn.netPaths.length >= 2 && drawn.netPaths.every((n) => n.tag === 'path' && n.d.includes('Q')) && drawn.junctions >= 1,
      `nets=${drawn.netPaths.length} junctions=${drawn.junctions}`);
    check('editor: refdes labels (R1/D1/U1)', /R1/.test(drawn.refs) && /D1/.test(drawn.refs) && /U1/.test(drawn.refs), drawn.refs);
    const wD = drawn.wireD || '';
    // The wire is a Catmull-Rom spline strand (c909c81): anchored at both
    // original points, sampled into many L segments between them.
    check('editor: wire renders as a spline strand',
      /^M300,500 L/.test(wD) && (wD.match(/L/g) || []).length >= 8 && wD.endsWith('500,620'),
      `${(wD.match(/L/g) || []).length} segs · ${wD.slice(0, 44)}…${wD.slice(-10)}`);

    // helper: world → screen coords using the live CTM of the canvas <g>
    const worldToScreen = (wx, wy) => pg.evaluate(([x, y]) => {
      const g = document.querySelector('.stage-svg > g');
      const m = g.getScreenCTM();
      const p = new DOMPoint(x, y).matrixTransform(m);
      return { x: p.x, y: p.y };
    }, [wx, wy]);

    // select the wire (click the first segment midpoint — world 400,500);
    // retry with fresh coordinates if the pointer math raced a relayout.
    let selected = null;
    for (let attempt = 0; attempt < 3 && !selected; attempt++) {
      const ptc = await worldToScreen(400, 500);
      await pg.mouse.click(ptc.x, ptc.y);
      selected = await until(() => pg.evaluate(() => ({
        sel: !!document.querySelector('.c-wire-group.sel'),
        bends: document.querySelectorAll('.c-bend').length,
      })), 4000);
      if (selected && !selected.sel) selected = null;
    }
    check('wire: click selects it and shows bend handles', !!selected && selected.sel && selected.bends === 3,
      selected ? `handles=${selected.bends}` : 'not selected');

    // drag the middle bend (world 500,500 → 560,540; snap 10 → exact)
    let pt = await worldToScreen(500, 500);
    await pg.mouse.move(pt.x, pt.y);
    await pg.mouse.down();
    pt = await worldToScreen(560, 540);
    await pg.mouse.move(pt.x, pt.y, { steps: 8 });
    await pg.mouse.up();
    const persisted = await until(() => {
      const pts = h.project.design.wires?.[0]?.points || [];
      return pts.length === 6 && pts[2] === 560 && pts[3] === 540 ? pts : null;
    }, 10000);
    check('wire: dragging a bend moves it (grid-snapped) and persists', !!persisted, persisted ? persisted.join(',') : 'no persist');

    // double-click the (new) first segment to insert a bend: segment 300,500 → 560,540; dbl at ~world 430,520
    pt = await worldToScreen(430, 519);
    await pg.mouse.dblclick(pt.x, pt.y);
    const grown = await until(() => {
      const pts = h.project.design.wires?.[0]?.points || [];
      return pts.length === 8 ? pts : null;
    }, 10000);
    check('wire: double-click inserts a bend (persists 8 coords)', !!grown, grown ? grown.join(',') : 'no insert');

    // alt-click the first bend handle to remove it
    const bends = await pg.evaluate(() => {
      const c = document.querySelector('.c-bend');
      const r = c.getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    });
    await pg.keyboard.down('Alt');
    await pg.mouse.click(bends.x, bends.y);
    await pg.keyboard.up('Alt');
    const trimmed = await until(() => {
      const pts = h.project.design.wires?.[0]?.points || [];
      return pts.length === 6 ? pts : null;
    }, 10000);
    check('wire: Alt-click removes a bend (back to 6 coords)', !!trimmed, trimmed ? trimmed.join(',') : 'no trim');

    // Escape clears the wire selection
    await pg.keyboard.press('Escape');
    await sleep(250);
    const escClear = await pg.evaluate(() => !document.querySelector('.c-wire-group.sel') && document.querySelectorAll('.c-bend').length === 0);
    check('wire: Escape clears selection + handles', escClear);

    check('editor: no console errors, no unanswered requests', h.errors.length === 0 && h.unhandled.length === 0, [...h.errors, ...h.unhandled].slice(0, 3).join(' | '));
  } finally {
    await h.close();
  }
  process.exit(done('P5c-2 editor symbols + wire bending') ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(1); });
