'use strict';
// The relay's address is written down in four places that have to agree: the
// page that connects to it (probelink.ts), the relay's default port, the
// policy the platform sends for the studio host (server/index.js) and the
// policy the Caddy front replaces it with (deploy/Caddyfile). A browser
// enforces whichever policy reaches it, so one that lags blocks the relay.
// Run: node --test studio/probe/csp.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { parseArgs } = require('./relay');

const ROOT = path.join(__dirname, '..', '..');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');
const sources = (policy, directive) => {
  const found = policy.split(';').map((d) => d.trim().split(/\s+/)).find((d) => d[0] === directive);
  assert.ok(found, `the policy has a ${directive} directive`);
  return found.slice(1);
};
const added = (wider, base) => wider.filter((s) => !base.includes(s));

test('the studio host\u2019s policy is the site\u2019s plus the relay\u2019s one address, from the platform and from Caddy alike', async () => {
  const { RELAY_URL } = await import('../app/src/canvas/probelink.ts');
  assert.equal(RELAY_URL, `ws://127.0.0.1:${parseArgs([]).listen}`, 'the page connects where the relay listens');

  const server = read('server', 'index.js');
  const site = /const CSP_POLICY = "([^"]+)";/.exec(server);
  const swap = /const STUDIO_CSP_POLICY = CSP_POLICY\.replace\("([^"]+)", "([^"]+)"\);/.exec(server);
  assert.ok(site && swap, 'server/index.js states both policies');
  const studio = site[1].replace(swap[1], swap[2]);
  assert.deepEqual(added(sources(studio, 'connect-src'), sources(site[1], 'connect-src')), [RELAY_URL]);
  assert.equal(studio.replace(` ${RELAY_URL}`, ''), site[1], 'and nothing else differs');

  const caddy = read('deploy', 'Caddyfile');
  const policy = /^\s*Content-Security-Policy "([^"]+)"$/m.exec(caddy);
  const map = /map \{host\} \{studio_relay\} \{\s*\{\$STUDIO_HOST:([^}\s]+)\} "([^"]*)"\s*default "([^"]*)"\s*\}/.exec(caddy);
  assert.ok(policy && map, 'deploy/Caddyfile sets one policy, with a per-host part');
  assert.equal(map[1], 'studio.zaplabs.me', 'the host Caddy widens the policy for is the platform\u2019s default studio host');
  assert.match(read('server', 'studio.js'), /process\.env\.STUDIO_HOST \|\| 'studio\.zaplabs\.me'/);
  const forStudio = policy[1].replace('{studio_relay}', map[2]);
  const forOthers = policy[1].replace('{studio_relay}', map[3]);
  assert.ok(!forOthers.includes('{') && !forOthers.includes('127.0.0.1'), 'every other host gets no relay source');
  assert.deepEqual(added(sources(forStudio, 'connect-src'), sources(forOthers, 'connect-src')), [RELAY_URL]);
  assert.equal(forStudio.replace(` ${RELAY_URL}`, ''), forOthers, 'and nothing else differs');
});
