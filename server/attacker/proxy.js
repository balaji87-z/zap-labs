// Same-origin console reverse proxy.
//
// Each ephemeral attacker box publishes a localhost port; the SPA used to embed it CROSS-ORIGIN
// (SPA on :3000, box on :<port>), where the browser blocks the async clipboard API — so copy-paste
// only half-worked. This proxy serves each box under the PLATFORM origin at `/console/<token>/`, so
// the embedded console iframe is SAME-ORIGIN with the SPA and `navigator.clipboard` is unrestricted.
//
// Scoped strictly to `/console/*`; every other route/upgrade is untouched. Gated by
// CONSOLE_SAME_ORIGIN (default on) so it can be disabled without a code change if a browser
// misbehaves — the box is still directly reachable on its port as a fallback.
//
// Path mapping per variant (the box is configured to match):
//   terminal — ttyd's base-path is set to `/console/<token>`, so the box serves ttyd at the SAME
//              path; the proxy passes `/console/<token>/*` THROUGH unchanged (its assets + `/ws`
//              all resolve correctly, whether ttyd builds relative or absolute URLs).
//   desktop  — websockify serves noVNC at root, so the proxy STRIPS the `/console/<token>` prefix →
//              box `/*` (vnc.html, /app/*, and the token-gated /websockify).
const http = require('http');
const net = require('net');

const enabled = () => (process.env.CONSOLE_SAME_ORIGIN || 'true') !== 'false';
// For the raw WS upgrade path (req.url is the full path incl. query).
const UPGRADE_RE = /^\/console\/([^/?]+)(\/[^?]*)?(\?.*)?$/;

// ── Pure routing helpers (unit-tested in proxy.test.js) ──
// Response headers a box must never set on the PLATFORM origin (mirrors the
// lab proxy's stripLabResponseHeaders): Set-Cookie would plant platform
// cookies (session fixation); framing/CSP/CORS overrides would undo ours.
// Exported for unit tests.
function stripConsoleResponseHeaders(headers) {
  if (!headers) return;
  for (const h of Object.keys(headers)) {
    const k = h.toLowerCase();
    if (k === 'set-cookie' || k === 'x-frame-options' ||
        k === 'content-security-policy' || k.startsWith('access-control-')) {
      delete headers[h];
    }
  }
}

// Credential request headers that must never be forwarded into a box.
function stripConsoleRequestHeaders(headers) {
  const out = { ...headers };
  delete out.authorization;
  delete out.cookie;
  delete out['proxy-authorization'];
  return out;
}

// Filter a raw HTTP handshake head (status line + headers), dropping the same
// response headers stripConsoleResponseHeaders removes. Used on the WS leg,
// where bytes are relayed manually and writeHead is unavailable.
function filterHandshakeHead(headBuf) {
  const idx = headBuf.indexOf('\r\n\r\n');
  if (idx === -1) return null; // incomplete head — wait for more bytes
  const lines = headBuf.slice(0, idx).toString('latin1').split('\r\n');
  const kept = lines.filter((l, i) => {
    if (i === 0) return true; // status line
    const c = l.indexOf(':');
    if (c === -1) return false;
    const k = l.slice(0, c).trim().toLowerCase();
    return k !== 'set-cookie' && k !== 'x-frame-options' &&
      k !== 'content-security-policy' && !k.startsWith('access-control-');
  });
  return Buffer.concat([
    Buffer.from(`${kept.join('\r\n')}\r\n\r\n`, 'latin1'),
    headBuf.slice(idx + 4),
  ]);
}
// Parse a WS-upgrade URL. Returns { token, rest } for a /console/<token>/… path, else null.
function matchConsoleUpgrade(url) {
  const m = UPGRADE_RE.exec(url || '');
  if (!m) return null;
  return { token: m[1], rest: (m[2] || '/') + (m[3] || '') };
}
// The upstream path for a box: desktop STRIPS the /console/<token> prefix (websockify serves at
// root); terminal passes the FULL path through (ttyd's base-path IS /console/<token>).
//   fullPath = the whole /console/<token>/… path; subPath = the remainder after /console/<token>.
function consoleTargetPath(variant, fullPath, subPath) {
  return variant === 'desktop' ? (subPath || '/') : (fullPath || '/');
}

module.exports = function mountConsoleProxy(app, manager) {
  // ── HTTP: /console/:token/* → box ──
  app.use('/console/:token', async (req, res, next) => {
    if (!enabled()) return next();
    let box;
    try { box = await manager.boxForToken(req.params.token); } catch { box = null; }
    if (!box) return res.status(404).type('text').send('console not found or expired');
    // express strips the mount prefix: req.url = the sub-path, req.originalUrl = the full path.
    const path = consoleTargetPath(box.variant, req.originalUrl, req.url);
    // Never forward caller credentials into the (deliberately vulnerable) box:
    // an RCE'd console would harvest the platform JWT from proxied headers.
    // Mirrors the lab proxy (server/index.js stripLabResponseHeaders).
    const proxyHeaders = { ...req.headers };
    delete proxyHeaders.authorization;
    delete proxyHeaders.cookie;
    delete proxyHeaders['proxy-authorization'];
    const upReq = http.request(
      { host: '127.0.0.1', port: box.port, method: req.method, path, headers: proxyHeaders },
      (upRes) => {
        stripConsoleResponseHeaders(upRes.headers);
        res.writeHead(upRes.statusCode || 502, upRes.headers);
        upRes.pipe(res);
      },
    );
    upReq.on('error', () => {
      if (!res.headersSent) res.status(502).type('text').send('console upstream error'); else res.destroy();
    });
    req.pipe(upReq);
  });

  // ── WebSocket upgrade: attach to the http.Server once it's listening ──
  return {
    attachUpgrade(server) {
      server.on('upgrade', (req, socket, head) => {
        const parsed = matchConsoleUpgrade(req.url);
        if (!parsed) return; // not a console socket — leave it (no other ws handlers exist)
        if (!enabled()) { socket.destroy(); return; }
        Promise.resolve()
          .then(() => manager.boxForToken(parsed.token))
          .then((box) => {
            if (!box) { socket.destroy(); return; }
            const path = consoleTargetPath(box.variant, req.url, parsed.rest);
            // Interactive terminal: disable Nagle on BOTH legs so single keystrokes (e.g. a held
            // backspace) aren't batched/delayed — otherwise the terminal feels laggy and keys seem
            // to "not register". ttyd sets NODELAY on its own socket; the proxy must too.
            socket.setNoDelay(true);
            const up = net.connect(box.port, '127.0.0.1', () => {
              up.setNoDelay(true);
              let line = `${req.method} ${path} HTTP/1.1\r\n`;
              for (let i = 0; i < req.rawHeaders.length; i += 2) {
                const k = String(req.rawHeaders[i]).toLowerCase();
                // Never forward caller credentials into the box (see HTTP leg).
                if (k === 'authorization' || k === 'cookie' || k === 'proxy-authorization') continue;
                line += `${req.rawHeaders[i]}: ${req.rawHeaders[i + 1]}\r\n`;
              }
              line += '\r\n';
              up.write(line);
              if (head && head.length) up.write(head);
              socket.pipe(up); // keystrokes: client → box, unfiltered
              // Relay the box's handshake through the header filter first, then
              // pipe the raw tunnel. A hostile box must not set cookies or
              // framing policy on the platform origin via the 101 response.
              let pending = Buffer.alloc(0);
              const onUpData = (chunk) => {
                pending = Buffer.concat([pending, chunk]);
                const filtered = filterHandshakeHead(pending);
                if (!filtered) return; // head incomplete — wait for more
                up.removeListener('data', onUpData);
                socket.write(filtered);
                up.pipe(socket);
              };
              up.on('data', onUpData);
            });
            up.on('error', () => socket.destroy());
            socket.on('error', () => up.destroy());
          })
          .catch(() => socket.destroy());
      });
    },
  };
};

// Exposed for unit tests.
module.exports.matchConsoleUpgrade = matchConsoleUpgrade;
module.exports.consoleTargetPath = consoleTargetPath;
module.exports.stripConsoleResponseHeaders = stripConsoleResponseHeaders;
module.exports.stripConsoleRequestHeaders = stripConsoleRequestHeaders;
module.exports.filterHandshakeHead = filterHandshakeHead;
