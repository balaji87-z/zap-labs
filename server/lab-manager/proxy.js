// ZAP-LABS control-plane reverse proxy (ROUTING_MODE=proxy only).
//
// Forwards /i/<token>/<rest> to the lab container behind that instance handle, so ONE
// origin (the control plane on :3000) serves both the ZAP-LABS UI and every launched lab.
// That's what lets a single Cloudflare "quick tunnel" (one hostname, no wildcard) expose
// the whole platform — the piece a bare :3000 tunnel can't do on its own.
//
// The wrinkle it solves: lab SPAs call absolute paths (`fetch('/api/...')`) and the XSS
// labs exfil to absolute paths (`/collect`). Served under a /i/<token>/ prefix those would
// hit the control plane, not the container. So for HTML responses we inject:
//   1. <base href="/i/<token>/">              — fixes relative assets/links
//   2. a tiny shim that rewrites absolute-path fetch/XHR/sendBeacon URLs to add the prefix
// The shim runs before the app's own (and any injected) scripts, so exploit exfil keeps
// working end-to-end through the proxy. On the `impossible` tiers the lab sets a strict CSP;
// we add the shim's nonce to that CSP so the shim runs while the lab's own script-blocking
// (which the tier is teaching) stays intact.
//
// Zero impact when ROUTING_MODE!=proxy: no instance carries a proxy token, so this handler
// only ever 502s a stray /i/ request — nothing else routes here.

const http = require('http');
const crypto = require('crypto');

const HOP_BY_HOP = new Set([
  'connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization',
  'te', 'trailer', 'transfer-encoding', 'upgrade',
]);

// Headers sent upstream to the container: drop hop-by-hop, force identity encoding (so we
// can inject into HTML), and point Host at the container.
function upstreamHeaders(reqHeaders, port) {
  const out = {};
  for (const [k, v] of Object.entries(reqHeaders)) {
    if (HOP_BY_HOP.has(k.toLowerCase())) continue;
    out[k] = v;
  }
  out.host = `127.0.0.1:${port}`;
  out['accept-encoding'] = 'identity';
  return out;
}

const prefixOf = (token) => `/i/${token}`;

// Rewrite an absolute-path value (Location header, etc.) to live under the instance prefix.
function addPrefix(value, token) {
  const P = prefixOf(token);
  if (typeof value !== 'string') return value;
  // strip an accidental absolute origin the container might emit
  const m = value.match(/^https?:\/\/127\.0\.0\.1(?::\d+)?(\/.*)?$/i);
  const path = m ? (m[1] || '/') : value;
  if (path.startsWith('//')) return value;          // protocol-relative — leave it
  if (path.startsWith('/') && !path.startsWith(P + '/') && path !== P) return P + path;
  return value;
}

// Copy response headers back to the client with the fixes the prefix needs.
function downstreamHeaders(upHeaders, token, nonce) {
  const out = {};
  for (const [k, v] of Object.entries(upHeaders)) {
    const lk = k.toLowerCase();
    if (HOP_BY_HOP.has(lk)) continue;
    if (lk === 'location') { out[k] = addPrefix(v, token); continue; }
    if (lk === 'set-cookie') { out[k] = scopeCookies(v, token); continue; }
    if (lk === 'content-security-policy' && nonce) { out[k] = addNonceToCsp(v, nonce); continue; }
    out[k] = v;
  }
  return out;
}

// Scope Set-Cookie to the instance prefix so instances don't share cookies with each other
// or with the control plane.
function scopeCookies(setCookie, token) {
  const P = prefixOf(token) + '/';
  const one = (c) =>
    /;\s*path=/i.test(c) ? c.replace(/;\s*path=[^;]*/i, `; Path=${P}`) : `${c}; Path=${P}`;
  return Array.isArray(setCookie) ? setCookie.map(one) : one(String(setCookie));
}

// Let the injected shim run under a strict CSP by adding its nonce to the governing
// script directive (script-src, else default-src). Leaves everything else untouched.
function addNonceToCsp(csp, nonce) {
  const src = String(csp);
  const tok = `'nonce-${nonce}'`;
  if (/script-src/i.test(src)) return src.replace(/script-src([^;]*)/i, (m) => `${m} ${tok}`);
  if (/default-src/i.test(src)) return src.replace(/default-src([^;]*)/i, (m) => `${m} ${tok}`);
  return src;
}

// The <base> + runtime URL-rewriting shim, injected at the top of <head>.
function injection(token, nonce) {
  const P = prefixOf(token);
  const shim =
    `(function(){var P=${JSON.stringify(P)};` +
    `function fix(u){try{if(typeof u==="string"&&u.charAt(0)==="/"&&u.charAt(1)!=="/"&&u.slice(0,P.length+1)!==P+"/"&&u!==P)return P+u;}catch(e){}return u;}` +
    `var of=window.fetch;if(of)window.fetch=function(i,init){try{if(typeof i==="string")return of(fix(i),init);if(i&&i.url)return of(new Request(fix(i.url),i),init);}catch(e){}return of(i,init);};` +
    `var xo=XMLHttpRequest.prototype.open;XMLHttpRequest.prototype.open=function(m,u){try{arguments[1]=fix(u);}catch(e){}return xo.apply(this,arguments);};` +
    `if(navigator.sendBeacon){var sb=navigator.sendBeacon.bind(navigator);navigator.sendBeacon=function(u,d){return sb(fix(u),d);};}` +
    `})();`;
  return `<base href="${P}/"><script nonce="${nonce}">${shim}</script>`;
}

// Insert the injection right after <head> (or, failing that, after <html>, or at the top).
function injectHtml(html, token, nonce) {
  const inj = injection(token, nonce);
  const head = html.match(/<head[^>]*>/i);
  if (head) return html.replace(head[0], head[0] + inj);
  const htmlTag = html.match(/<html[^>]*>/i);
  if (htmlTag) return html.replace(htmlTag[0], htmlTag[0] + inj);
  return inj + html;
}

function notReady(res, token) {
  if (res.headersSent) return;
  res.status(502).type('text/html').send(
    `<!doctype html><meta charset=utf-8><title>Lab not available</title>` +
    `<body style="font:15px system-ui;max-width:34rem;margin:12vh auto;padding:0 1rem;color:#334">` +
    `<h1 style="font-size:1.2rem">This lab instance isn't running</h1>` +
    `<p>It may have expired, been terminated, or is still starting. Go back to ZAP-LABS and launch it again.</p>` +
    `<p><a href="/">← Back to ZAP-LABS</a></p></body>`,
  );
}

// Express handler mounted at /i/:token — req.url is the remainder after the mount path.
function makeLabProxy(manager) {
  return async function labProxy(req, res) {
    const token = req.params.token;
    let target;
    try { target = await manager.instanceByProxyToken(token); } catch { target = null; }
    if (!target) return notReady(res, token);

    const path = req.url && req.url !== '' ? req.url : '/';
    const upstream = http.request(
      { host: '127.0.0.1', port: target.port, method: req.method, path, headers: upstreamHeaders(req.headers, target.port) },
      (up) => {
        const isHtml = String(up.headers['content-type'] || '').toLowerCase().includes('text/html');
        if (!isHtml) {
          res.writeHead(up.statusCode || 200, downstreamHeaders(up.headers, token));
          up.pipe(res);
          return;
        }
        const chunks = [];
        let size = 0;
        up.on('data', (d) => { size += d.length; if (size <= 8 * 1024 * 1024) chunks.push(d); });
        up.on('end', () => {
          const nonce = crypto.randomBytes(12).toString('base64');
          const body = injectHtml(Buffer.concat(chunks).toString('utf8'), token, nonce);
          const headers = downstreamHeaders(up.headers, token, nonce);
          delete headers['content-length']; delete headers['Content-Length'];
          headers['Content-Length'] = Buffer.byteLength(body);
          res.writeHead(up.statusCode || 200, headers);
          res.end(body);
        });
        up.on('error', () => { if (!res.headersSent) notReady(res, token); });
      },
    );
    upstream.on('error', () => notReady(res, token));
    req.pipe(upstream);
  };
}

module.exports = { makeLabProxy };
