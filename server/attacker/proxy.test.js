const { test } = require('node:test');
const assert = require('node:assert');
const { matchConsoleUpgrade, consoleTargetPath } = require('./proxy');

test('matchConsoleUpgrade parses /console/<token>/… paths', () => {
  assert.deepStrictEqual(matchConsoleUpgrade('/console/abc123/ws'), { token: 'abc123', rest: '/ws' });
  assert.deepStrictEqual(matchConsoleUpgrade('/console/abc123/'), { token: 'abc123', rest: '/' });
  // root with no trailing slash still yields token + '/'
  assert.deepStrictEqual(matchConsoleUpgrade('/console/abc123'), { token: 'abc123', rest: '/' });
  // query string is preserved in rest (websockify token gate: ?token=…)
  assert.deepStrictEqual(
    matchConsoleUpgrade('/console/tok/websockify?token=tok'),
    { token: 'tok', rest: '/websockify?token=tok' },
  );
});

test('matchConsoleUpgrade rejects non-console upgrades', () => {
  for (const url of ['/ws', '/api/x', '/', '/consolexyz/tok/ws', '', undefined]) {
    assert.strictEqual(matchConsoleUpgrade(url), null, `${url} should not match`);
  }
});

test('consoleTargetPath: desktop STRIPS the prefix, terminal passes the full path', () => {
  // desktop → the sub-path (websockify serves at root)
  assert.strictEqual(consoleTargetPath('desktop', '/console/tok/vnc.html', '/vnc.html'), '/vnc.html');
  assert.strictEqual(consoleTargetPath('desktop', '/console/tok/websockify?token=tok', '/websockify?token=tok'), '/websockify?token=tok');
  // terminal → the full path (ttyd base-path is /console/<token>)
  assert.strictEqual(consoleTargetPath('terminal', '/console/tok/', '/'), '/console/tok/');
  assert.strictEqual(consoleTargetPath('terminal', '/console/tok/ws', '/ws'), '/console/tok/ws');
});

test('consoleTargetPath tolerates empty sub-paths', () => {
  assert.strictEqual(consoleTargetPath('desktop', '/console/tok', ''), '/');
  assert.strictEqual(consoleTargetPath('terminal', '', ''), '/');
});
