// Compiled sketches for the offline harnesses.
//
// The stand-in API has no compiler, and a browser check that a program RUNS
// needs a real image. Each fixture is the real compile service's answer
// (buildSketch in server/studio-compile.js) for one sketch, stored beside the
// sketch it was built from:
//   scripts/fixtures/<name>.ino    the source the page generated
//   scripts/fixtures/<name>.json   { ok, hex, stderr, flashBytes, fitsTarget }
//
//   const sketch = await compiler(page, 'p12b-blink');
//   …                                  // the page compiles and runs
//   ok(sketch.refused.length === 0, …)
//
// compiler() answers POST /api/studio/compile from the fixture, and only for
// exactly that source. A page that generates a different sketch is refused,
// so a harness can never pass on an image that is not its program's.
//
// Rebuild after the code generator changes (needs the vendored toolchain,
// scripts/studio-p12-vendor-avr.sh):
//   STUDIO_FIXTURES=write node scripts/<the harness>.js
const fs = require('fs');
const path = require('path');

const DIR = path.join(__dirname, 'fixtures');

async function compiler(page, name) {
  const ino = path.join(DIR, `${name}.ino`);
  const json = path.join(DIR, `${name}.json`);
  const state = { name, calls: 0, refused: [] };
  await page.route('**/api/studio/compile', async (route) => {
    let source = '';
    try { source = String(route.request().postDataJSON().source || ''); } catch { /* no body */ }
    state.calls += 1;
    if (process.env.STUDIO_FIXTURES === 'write') {
      const { buildSketch } = require('../server/studio-compile');
      const result = await buildSketch(source);
      if (!result.ok) throw new Error(`fixture ${name}: the sketch does not compile: ${result.stderr}`);
      fs.mkdirSync(DIR, { recursive: true });
      fs.writeFileSync(ino, source);
      fs.writeFileSync(json, JSON.stringify(result, null, 2) + '\n');
    }
    const built = fs.existsSync(ino) && fs.existsSync(json) && fs.readFileSync(ino, 'utf8') === source;
    if (!built) {
      state.refused.push(source);
      const error = `no compiled fixture for this sketch: rebuild scripts/fixtures/${name} (STUDIO_FIXTURES=write)`;
      return route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ ok: false, error }) });
    }
    return route.fulfill({ status: 200, contentType: 'application/json', body: fs.readFileSync(json, 'utf8') });
  });
  return state;
}

module.exports = { compiler };
