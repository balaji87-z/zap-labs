const { test } = require('node:test');
const assert = require('node:assert');
const { matchConsoleUpgrade, consoleTargetPath, stripConsoleResponseHeaders,
  stripConsoleRequestHeaders, filterHandshakeHead } = require('./proxy');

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

test('stripConsoleRequestHeaders drops credentials, keeps the rest', () => {
  const out = stripConsoleRequestHeaders({
    authorization: 'Bearer x', cookie: 's=1', 'proxy-authorization': 'Basic y',
    host: 'h', 'user-agent': 'u', 'sec-websocket-key': 'k',
  });
  assert.deepStrictEqual(out, { host: 'h', 'user-agent': 'u', 'sec-websocket-key': 'k' });
});

test('stripConsoleResponseHeaders drops platform-dangerous headers', () => {
  const h = {
    'content-type': 'text/html', 'set-cookie': ['a=1'], 'X-Frame-Options': 'DENY',
    'Content-Security-Policy': "default-src 'none'", 'access-control-allow-origin': '*',
    'x-custom': 'kept',
  };
  stripConsoleResponseHeaders(h);
  assert.deepStrictEqual(h, { 'content-type': 'text/html', 'x-custom': 'kept' });
});

test('filterHandshakeHead strips dangerous headers, preserves body bytes', () => {
  const raw = Buffer.from(
    'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nSet-Cookie: evil=1\r\nX-Frame-Options: DENY\r\n\r\nBINARY-DATA',
    'latin1',
  );
  const out = filterHandshakeHead(raw);
  assert.ok(out);
  const s = out.toString('latin1');
  assert.match(s, /101 Switching Protocols/);
  assert.match(s, /Upgrade: websocket/);
  assert.doesNotMatch(s, /evil/);
  assert.doesNotMatch(s, /DENY/);
  assert.ok(s.endsWith('BINARY-DATA'), 'post-head bytes preserved');
});

test('filterHandshakeHead waits for a complete head', () => {
  assert.strictEqual(filterHandshakeHead(Buffer.from('HTTP/1.1 101\r\nUpgrade: x\r\n')), null);
});
