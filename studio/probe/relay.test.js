'use strict';
// The probe relay (studio/probe/relay.js): bytes in, WebSocket text frames out,
// to pages from the Studio or this machine only — and the real serial path,
// exercised against a pseudo-terminal standing in for the USB port.
// Run: node --test studio/probe/relay.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const { createRelay, originAllowed, parseArgs } = require('./relay');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const probeModule = () => import('../app/src/canvas/probe.ts');

function client(port) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}`);
  const got = [];
  ws.onmessage = (e) => got.push(String(e.data));
  const opened = new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = () => reject(new Error('socket error')); });
  const closed = new Promise((resolve) => { ws.onclose = resolve; });
  return { ws, got, opened, closed, text: () => got.join('') };
}

async function until(cond, what, ms = 4000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (cond()) return; await sleep(20); }
  assert.fail(`timed out waiting for ${what}`);
}

test('originAllowed: the Studio and this machine, nothing else unless named', () => {
  for (const o of ['https://studio.zaplabs.me', 'http://studio.zaplabs.me:3000', 'http://localhost:5173', 'http://127.0.0.1:3000', 'http://app.localhost', undefined]) {
    assert.equal(originAllowed(o, []), true, String(o));
  }
  for (const o of ['https://evil.example', 'https://zaplabs.me', 'https://studio.zaplabs.me.evil.example', 'null', 'not a url']) {
    assert.equal(originAllowed(o, []), false, o);
  }
  assert.equal(originAllowed('https://evil.example', ['https://evil.example']), true, '--allow-origin adds one');
});

test('parseArgs reads the options and refuses what it does not know', () => {
  assert.deepEqual(parseArgs(['--port', '/dev/x', '--listen', '9000', '--allow-origin', 'https://A.test/']),
    { port: '/dev/x', stdin: false, list: false, listen: 9000, origins: ['https://a.test'], help: false });
  assert.equal(parseArgs([]).listen, 8787);
  assert.throws(() => parseArgs(['--bogus']), /unknown option/);
  assert.throws(() => parseArgs(['--listen', 'abc']), /port number/);
  assert.throws(() => parseArgs(['--port']), /needs a path/);
});

test('every chunk reaches every connected page, in order', async (t) => {
  const relay = createRelay({ listen: 0 });
  const port = await relay.start();
  t.after(() => relay.stop());
  const a = client(port);
  const b = client(port);
  await Promise.all([a.opened, b.opened]);
  await until(() => relay.clients.size === 2, 'both pages to be registered');
  relay.write(Buffer.from('$ZPF,1,10,'));
  relay.write('0,0,0,0,0,0,0*00\r\n');
  relay.write('x'.repeat(70000) + '\n');   // a payload past both length encodings
  await until(() => a.text().length === 70029 && b.text().length === 70029, 'the bytes to arrive');
  assert.ok(a.text().startsWith('$ZPF,1,10,0,0,0,0,0,0,0*00\r\n'));
  assert.equal(a.text(), b.text());
  a.ws.close(); b.ws.close();
});

test('a page that connects late is first told the last hello', async (t) => {
  const relay = createRelay({ listen: 0 });
  const port = await relay.start();
  t.after(() => relay.stop());
  relay.write('$ZPH,1,old,5000,100,10*00\r\n$ZPF,1,1,0,0,0,0,0,0,0*00\r\n$ZPH,1,zap-');
  relay.write('probe/1.0,4980,100,10*00\r\n$ZPF,2,2,0,0,0,0,0,0,0*00\r\n');
  const late = client(port);
  await late.opened;
  await until(() => late.got.length === 1, 'the cached hello');
  assert.equal(late.got[0], '$ZPH,1,zap-probe/1.0,4980,100,10*00\r\n', 'the newest hello, reassembled across chunks');
  late.ws.close();
});

test('a web page from another site is refused; bytes that are not text still make valid frames', async (t) => {
  const logs = [];
  const relay = createRelay({ listen: 0, log: (m) => logs.push(m) });
  const port = await relay.start();
  t.after(() => relay.stop());
  const status = await new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1', port, headers: {
        Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Version': '13',
        'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==', Origin: 'https://evil.example',
      },
    });
    req.on('response', (res) => resolve(res.statusCode));
    req.on('upgrade', () => resolve(101));
    req.on('error', reject);
    req.end();
  });
  assert.equal(status, 403);
  assert.match(logs.join('\n'), /refused a connection from https:\/\/evil\.example/);
  assert.equal(relay.clients.size, 0);

  const plain = await fetch(`http://127.0.0.1:${port}/`);
  assert.equal(plain.status, 426, 'a plain HTTP request is told this is a WebSocket endpoint');

  const c = client(port);
  await c.opened;
  await until(() => relay.clients.size === 1, 'the page to be registered');
  relay.write(Buffer.from([0x24, 0xff, 0xfe, 0x80, 0x0a]));   // line noise from a wrong baud rate
  await until(() => c.got.length === 1, 'the frame');
  assert.equal(c.got[0].length, 5, 'delivered as text, not a protocol error');
  c.ws.close();
  await c.closed;
  await until(() => relay.clients.size === 0, 'the closed page to be forgotten');
});

// ── the serial path, against a pseudo-terminal ──────────────────────────────

const PTY = `
import os, pty, sys
master, slave = pty.openpty()
print(os.ttyname(slave), flush=True)
for line in sys.stdin.buffer:
    os.write(master, line)
`;
const python = process.platform !== 'win32' && spawnSync('python3', ['-c', 'import pty'], { stdio: 'ignore' }).status === 0;

test('the relay reads a serial device and the Studio decoder reads the relay', { skip: python ? false : 'needs python3 to make a pseudo-terminal' }, async (t) => {
  const { encodeFrame, encodeHello, ProbeDecoder } = await probeModule();
  const pty = spawn('python3', ['-u', '-c', PTY], { stdio: ['pipe', 'pipe', 'inherit'] });
  t.after(() => pty.kill());
  const device = await new Promise((resolve) => pty.stdout.once('data', (d) => resolve(String(d).trim())));
  assert.match(device, /^\/dev\//);

  const relay = spawn(process.execPath, [path.join(__dirname, 'relay.js'), '--port', device, '--listen', '0'], { stdio: ['ignore', 'ignore', 'pipe'] });
  t.after(() => relay.kill());
  let log = '';
  relay.stderr.on('data', (d) => { log += d; });
  await until(() => /ws:\/\/127\.0\.0\.1:(\d+)/.test(log), `the relay to listen (${log})`);
  const port = Number(log.match(/ws:\/\/127\.0\.0\.1:(\d+)/)[1]);

  const c = client(port);
  await c.opened;
  const hello = { proto: 1, firmware: 'zap-probe/1.0', vrefMv: 4980, hz: 100, adcBits: 10 };
  const frames = [0, 1, 2, 3, 4].map((seq) => ({ seq, ms: seq * 10, analog: [seq, 100, 200, 300, 400, 1023], dmask: 0x801 }));
  pty.stdin.write(encodeHello(hello) + frames.map(encodeFrame).join(''));

  const decoder = new ProbeDecoder();
  const events = [];
  let fed = 0;
  await until(() => {
    while (fed < c.got.length) events.push(...decoder.push(c.got[fed++]));
    return decoder.frames === frames.length;
  }, 'five frames through the relay');
  assert.deepEqual(events[0], { kind: 'hello', hello });
  assert.deepEqual(events.filter((e) => e.kind === 'frame').map((e) => e.frame), frames, 'byte-exact: the port is raw, no line-ending translation');
  assert.equal(decoder.bad + decoder.dropped, 0);
  c.ws.close();
});

test('a port that does not exist is named, not a stack trace', () => {
  const r = spawnSync(process.execPath, [path.join(__dirname, 'relay.js'), '--port', '/dev/zap-no-such-port'], { encoding: 'utf8' });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /^relay: \/dev\/zap-no-such-port does not exist\. Run with --list to see the ports\.\n$/);
});
