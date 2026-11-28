// Public-site harness support: the Studio's marketing site, docs, journal and
// tools served by the REAL server (server/index.js), started here on a free
// port with no database configured. Nothing is stood in for: the routing, the
// headers and the compression are the server's own. Only what needs an
// account or stored data is out of reach (sign-in, boards, the gallery's
// rows); harnesses for those stay live (scripts/harness-auth.js).
//
//   const { serve } = require('./studio-site-harness');
//   const site = await serve();   // → { base, host, port, launchArgs, req, close }
//   const browser = await chromium.launch({ args: site.launchArgs });
//   await page.goto(site.base + '/docs');
//   const r = await site.req('GET', '/sitemap.xml');   // → { status, headers, text, json() }
//
// The server answers as the Studio only for its own host name, so the browser
// is told to resolve that name to this machine (launchArgs) and req() sends
// it as the Host header.
const http = require('http');
const net = require('net');
const path = require('path');
const { spawn } = require('child_process');

const ROOT = path.join(__dirname, '..');
const HOST = 'studio.zaplabs.me';

const freePort = () => new Promise((resolve, reject) => {
  const s = net.createServer();
  s.once('error', reject);
  s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
});

async function serve() {
  const port = await freePort();
  // Empty values win over a local .env (the server's loader only fills what is
  // unset), so the server is never pointed at a real database or mail service.
  // DOCKER_HOST names a port nothing listens on: the lab manager finds no
  // Docker and leaves this machine's containers alone.
  const env = {
    ...process.env, PORT: String(port), STUDIO_HOST: HOST,
    SUPABASE_URL: '', SUPABASE_SERVICE_KEY: '', STUDIO_SUPABASE_URL: '', STUDIO_SUPABASE_SERVICE_KEY: '',
    RESEND_API_KEY: '', TURNSTILE_SECRET: '', TURNSTILE_SITEKEY: '', ALLOW_DEV_LAUNCH: '', PUBLIC_EXPOSE: '',
    DOCKER_HOST: 'tcp://127.0.0.1:1',
  };
  const child = spawn(process.execPath, [path.join(ROOT, 'server', 'index.js')], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`the server did not start within 20 s:\n${log}`)), 20000);
    const seen = (chunk) => {
      log += chunk;
      if (log.includes(`http://localhost:${port}`)) { clearTimeout(timer); resolve(); }
    };
    child.stdout.on('data', seen);
    child.stderr.on('data', (chunk) => { log += chunk; });
    child.once('exit', (code) => { clearTimeout(timer); reject(new Error(`the server exited (${code}) before it listened:\n${log}`)); });
  });

  const req = (method, p, { body, headers, host = HOST } = {}) => new Promise((resolve, reject) => {
    const data = body === undefined ? null : (typeof body === 'string' ? body : JSON.stringify(body));
    const r = http.request({
      hostname: '127.0.0.1', port, path: p, method,
      headers: { Host: host, ...(data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}), ...(headers || {}) },
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const bytes = Buffer.concat(chunks);
        const text = bytes.toString('utf8');
        resolve({ status: res.statusCode, headers: res.headers, bytes, text, json: () => { try { return JSON.parse(text); } catch { return null; } } });
      });
    });
    r.on('error', reject);
    if (data) r.write(data);
    r.end();
  });

  const close = () => new Promise((resolve) => {
    if (child.exitCode !== null) return resolve();
    child.once('exit', () => resolve());
    child.kill();
  });

  return {
    base: `http://${HOST}:${port}`, host: HOST, port, req, close,
    launchArgs: [`--host-resolver-rules=MAP ${HOST} 127.0.0.1`],
  };
}

module.exports = { serve, HOST, ROOT };
