#!/usr/bin/env node
'use strict';
// ZapLabs probe relay — for browsers that cannot open a serial port themselves
// (Safari, Firefox). It reads the probe's USB serial port and re-sends every
// byte to the Studio's Probe panel over a WebSocket on this machine only.
// In the other direction it passes on exactly one kind of thing: a probe
// command (a hello request, or a checksummed $ZPC line asking for a fast
// capture). Anything else a page sends is dropped, never written to the port.
//
//   node studio/probe/relay.js                    use the one USB serial port found
//   node studio/probe/relay.js --port /dev/cu.usbmodem1101
//   node studio/probe/relay.js --list             show the candidate ports
//   node studio/probe/relay.js --stdin            relay standard input instead (tests, replays)
//   --listen 8787                                 the WebSocket port (the Studio expects 8787)
//   --allow-origin https://example.test           also accept pages from this origin
//
// No dependencies: the port is configured with the system's `stty` and the
// WebSocket side is the handful of RFC 6455 frames this needs. macOS and Linux.
const http = require('http');
const crypto = require('crypto');
const fs = require('fs');
const { spawnSync } = require('child_process');

const BAUD = 115200;
const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MAX_CLIENT_BUFFER = 1 << 20;   // a page that stops reading is dropped, not buffered forever
const MAX_INCOMING = 4096;
const MAX_COMMAND = 48;              // the firmware's command buffer (zap_frame.h)

/**
 * A line a page sent, as the probe command it is, or null when it is not one.
 * The port is a device's input: only "?" and a $ZPC line whose checksum holds
 * go through, with their line ending normalised.
 */
function probeCommand(line) {
  const text = String(line).replace(/[\r\n]+$/, '');
  if (text === '?') return '?\n';
  if (text.length > MAX_COMMAND || !/^\$ZPC,[0-9A-Z,]+\*[0-9A-F]{2}$/.test(text)) return null;
  let x = 0;
  for (let i = 1; i < text.length - 3; i++) x ^= text.charCodeAt(i);
  return x.toString(16).toUpperCase().padStart(2, '0') === text.slice(-2) ? `${text}\n` : null;
}

function parseArgs(argv) {
  const o = { port: null, stdin: false, list: false, listen: 8787, origins: [], help: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--port') o.port = argv[++i];
    else if (a === '--stdin') o.stdin = true;
    else if (a === '--list') o.list = true;
    else if (a === '--listen') o.listen = Number(argv[++i]);
    else if (a === '--allow-origin') o.origins.push(String(argv[++i] || '').toLowerCase().replace(/\/$/, ''));
    else if (a === '--help' || a === '-h') o.help = true;
    else throw new Error(`unknown option: ${a}`);
  }
  if (!Number.isInteger(o.listen) || o.listen < 0 || o.listen > 65535) throw new Error('--listen needs a port number');
  if (o.port === undefined) throw new Error('--port needs a path');
  return o;
}

function candidatePorts() {
  let names = [];
  try { names = fs.readdirSync('/dev'); } catch { /* no /dev */ }
  return names
    .filter((n) => /^cu\.(usbmodem|usbserial|wchusbserial|SLAB_USBtoUART)/.test(n) || /^tty(ACM|USB)\d+$/.test(n))
    .map((n) => `/dev/${n}`)
    .sort();
}

// The Studio itself, and anything served from this machine. A request with
// no Origin header is not a web page (a script or a test), so it is let in.
function originAllowed(origin, extra) {
  if (!origin) return true;
  let u;
  try { u = new URL(origin); } catch { return false; }
  const host = u.hostname.toLowerCase();
  if (host === 'studio.zaplabs.me' || host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host.endsWith('.localhost')) return true;
  return extra.includes(origin.toLowerCase().replace(/\/$/, ''));
}

// ── WebSocket framing (server side: unmasked text out, masked control in) ─────

function frame(opcode, payload) {
  const n = payload.length;
  let head;
  if (n < 126) head = Buffer.from([0x80 | opcode, n]);
  else if (n < 65536) { head = Buffer.alloc(4); head[0] = 0x80 | opcode; head[1] = 126; head.writeUInt16BE(n, 2); }
  else { head = Buffer.alloc(10); head[0] = 0x80 | opcode; head[1] = 127; head.writeBigUInt64BE(BigInt(n), 2); }
  return Buffer.concat([head, payload]);
}

/** Takes complete frames off the front of `buf`; returns what is left. */
function readFrames(buf, onFrame) {
  for (;;) {
    if (buf.length < 2) return buf;
    const opcode = buf[0] & 0x0f;
    const masked = (buf[1] & 0x80) !== 0;
    let len = buf[1] & 0x7f;
    let at = 2;
    if (len === 126) { if (buf.length < 4) return buf; len = buf.readUInt16BE(2); at = 4; }
    else if (len === 127) { if (buf.length < 10) return buf; len = Number(buf.readBigUInt64BE(2)); at = 10; }
    if (len > MAX_INCOMING) { onFrame(0x8, Buffer.alloc(0)); return Buffer.alloc(0); }
    const need = at + (masked ? 4 : 0) + len;
    if (buf.length < need) return buf;
    let payload = buf.subarray(at + (masked ? 4 : 0), need);
    if (masked) {
      const key = buf.subarray(at, at + 4);
      payload = Buffer.from(payload);
      for (let i = 0; i < payload.length; i++) payload[i] ^= key[i & 3];
    }
    onFrame(opcode, payload);
    buf = buf.subarray(need);
  }
}

/**
 * The relay: a WebSocket server on 127.0.0.1 that sends each chunk passed to
 * `write` to every connected page. A page that connects mid-stream is first
 * sent the probe's last hello, so it knows the reference voltage at once.
 * `toProbe` is given each probe command a page sends; without it the relay
 * only listens.
 */
function createRelay({ listen = 8787, origins = [], log = () => {}, toProbe = null } = {}) {
  const clients = new Set();
  let lastHello = null;
  let tail = '';
  let saidListenOnly = false;

  const fromPage = (payload) => {
    for (const line of payload.toString('latin1').split('\n')) {
      if (!line.trim()) continue;
      const command = probeCommand(line);
      if (!command) { log('dropped a message from a page that is not a probe command'); continue; }
      if (toProbe) toProbe(command);
      else if (!saidListenOnly) { saidListenOnly = true; log('a page sent the probe a command, but this relay only listens (it is not reading a serial port)'); }
    }
  };

  const server = http.createServer((req, res) => {
    res.writeHead(426, { 'Content-Type': 'text/plain; charset=utf-8', Upgrade: 'websocket' });
    res.end('ZapLabs probe relay. Connect to it from the Probe panel in ZapLabs Studio.\n');
  });

  server.on('upgrade', (req, socket) => {
    const key = req.headers['sec-websocket-key'];
    const refuse = (status) => { socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\n\r\n`); };
    if (String(req.headers.upgrade || '').toLowerCase() !== 'websocket' || !key || req.headers['sec-websocket-version'] !== '13') return refuse('400 Bad Request');
    if (!originAllowed(req.headers.origin, origins)) {
      log(`refused a connection from ${req.headers.origin} (add --allow-origin to accept it)`);
      return refuse('403 Forbidden');
    }
    const accept = crypto.createHash('sha1').update(key + WS_GUID).digest('base64');
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    socket.setNoDelay(true);
    clients.add(socket);
    log(`page connected (${clients.size} now)`);
    if (lastHello) socket.write(frame(0x1, Buffer.from(lastHello)));

    let pending = Buffer.alloc(0);
    const drop = () => { if (clients.delete(socket)) log(`page disconnected (${clients.size} left)`); socket.destroy(); };
    socket.on('data', (d) => {
      pending = readFrames(Buffer.concat([pending, d]), (opcode, payload) => {
        if (opcode === 0x8) { socket.write(frame(0x8, Buffer.alloc(0))); drop(); }
        else if (opcode === 0x9) socket.write(frame(0xA, payload));
        else if (opcode === 0x1 || opcode === 0x2) fromPage(payload);
      });
    });
    socket.on('close', drop);
    socket.on('error', drop);
  });

  return {
    server,
    clients,
    start: () => new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(listen, '127.0.0.1', () => resolve(server.address().port));
    }),
    write(chunk) {
      const text = Buffer.isBuffer(chunk) ? chunk.toString('latin1') : String(chunk);
      // remember the newest hello line for pages that connect later
      tail += text;
      let nl;
      while ((nl = tail.indexOf('\n')) >= 0) {
        const line = tail.slice(0, nl + 1);
        tail = tail.slice(nl + 1);
        if (line.startsWith('$ZPH,')) lastHello = line;
      }
      if (tail.length > 512) tail = '';
      // a text frame must be valid UTF-8, whatever line noise the port delivered
      const out = frame(0x1, Buffer.from(text, 'utf8'));
      for (const socket of clients) {
        if (socket.writableLength > MAX_CLIENT_BUFFER) { clients.delete(socket); socket.destroy(); continue; }
        socket.write(out);
      }
    },
    stop: () => new Promise((resolve) => {
      for (const socket of clients) socket.destroy();
      clients.clear();
      server.close(() => resolve());
    }),
  };
}

/** Opens a serial port raw at 115200 baud; returns its byte stream, with `send(text)` to write to the same port. */
function openSerial(path) {
  // macOS: the tty.* node waits for a carrier signal that never comes; cu.* does not
  const dev = path.replace(/^\/dev\/tty\.(usb|wch|SLAB)/, '/dev/cu.$1');
  let fd;
  try {
    fd = fs.openSync(dev, fs.constants.O_RDWR | fs.constants.O_NOCTTY);
  } catch (e) {
    throw new Error(e.code === 'ENOENT' ? `${dev} does not exist. Run with --list to see the ports.`
      : e.code === 'EBUSY' || e.code === 'EACCES' ? `${dev} cannot be opened (${e.code}). Close anything else using it; on Linux, add yourself to the dialout group.`
        : `${dev}: ${e.message}`);
  }
  const stty = spawnSync('stty', [String(BAUD), 'raw', '-echo', 'clocal'], { stdio: [fd, 'pipe', 'pipe'], encoding: 'utf8' });
  if (stty.error || stty.status !== 0) {
    fs.closeSync(fd);
    throw new Error(`could not configure ${dev}: ${stty.error ? stty.error.message : stty.stderr.trim()}`);
  }
  const stream = fs.createReadStream(null, { fd, highWaterMark: 1024 });
  stream.send = (text) => { fs.write(fd, Buffer.from(String(text), 'latin1'), () => {}); };
  return stream;
}

async function main() {
  const o = parseArgs(process.argv.slice(2));
  const log = (m) => process.stderr.write(`[relay] ${m}\n`);
  if (o.help) {
    process.stdout.write(fs.readFileSync(__filename, 'utf8').split('\n').slice(2, 15).map((l) => l.replace(/^\/\/ ?/, '')).join('\n') + '\n');
    return;
  }
  const ports = candidatePorts();
  if (o.list) {
    process.stdout.write(ports.length ? ports.join('\n') + '\n' : 'No USB serial ports found.\n');
    return;
  }

  let source;
  let name;
  if (o.stdin) {
    source = process.stdin;
    name = 'standard input';
  } else {
    const port = o.port || (ports.length === 1 ? ports[0] : null);
    if (!port) {
      throw new Error(ports.length
        ? `several USB serial ports found; pick one with --port:\n  ${ports.join('\n  ')}`
        : 'no USB serial port found. Plug the probe in, or name the port with --port.');
    }
    source = openSerial(port);
    name = port;
  }

  const relay = createRelay({ listen: o.listen, origins: o.origins, log, toProbe: source.send ? (command) => source.send(command) : null });
  const listening = await relay.start().catch((e) => {
    throw new Error(e.code === 'EADDRINUSE' ? `port ${o.listen} is already in use. Is another relay running?` : e.message);
  });
  log(`relaying ${name} on ws://127.0.0.1:${listening}`);
  source.on('data', (d) => relay.write(d));
  // a blocked serial read would keep the process alive: leave explicitly
  source.on('end', () => { log(`${name} closed`); process.exit(0); });
  source.on('error', (e) => { log(`${name}: ${e.message}`); process.exit(1); });
  process.on('SIGINT', () => process.exit(0));
  process.on('SIGTERM', () => process.exit(0));
}

if (require.main === module) {
  main().catch((e) => { process.stderr.write(`relay: ${e.message}\n`); process.exit(1); });
}

module.exports = { createRelay, originAllowed, parseArgs, candidatePorts, openSerial, probeCommand };
