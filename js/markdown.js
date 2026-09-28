// Small, dependency-free helpers shared by the SPA. Extracted from app-spa.js so they can be
// unit-tested in Node (js/ is an ESM dir — see js/package.json) and reused without the DOM.

// HTML-escape any config-provided string before it goes into an innerHTML template (e.g. a lab's
// security label like "Strips <script>…" — which would otherwise be parsed as a real tag and
// corrupt the markup).
export const escHtml = (s) =>
  String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

// Compact, dependency-free Markdown → HTML for the in-app walkthrough panel. Input is our own
// trusted SOLUTION.md, but everything is HTML-escaped first anyway. Covers what the guides use:
// headings, fenced code, lists, blockquotes, bold, inline code, links.
export function mdToHtml(md) {
  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const inline = (s) =>
    esc(s)
      .replace(/`([^`]+)`/g, (_, c) => `<code>${c}</code>`)
      .replace(/\*\*([^*]+)\*\*/g, (_, c) => `<strong>${c}</strong>`)
      // Links: the URL lands in href="…" unescaped by the pipeline above, so
      // allowlist the scheme — a javascript:/data: URL (or a quote-breakout) in a
      // contributed SOLUTION.md would otherwise execute in the walkthrough panel.
      .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, t, u) => {
        // Check the DECODED form: esc() above turned & into &amp;, which would
        // otherwise hide java&#x09;script: from the scheme test. (The escaped
        // output is safe either way — this just keeps the verdict consistent.)
        const norm = String(u).replace(/&amp;/g, '&').replace(/&#x?[\da-f0-9]+;?/gi, '').replace(/\s+/g, '');
        const hasScheme = /^[a-z][a-z0-9+.-]*:/i.test(norm);
        if ((hasScheme && !/^(https?:|mailto:)/i.test(norm)) || /["<>]/.test(String(u))) {
          return `<code>${t}</code>`; // javascript:/data:/quote-breakout → inert text
        }
        const safe = String(u).replace(/&/g, '&amp;').replace(/"/g, '&quot;');
        return `<a href="${safe}" target="_blank" rel="noopener">${t}</a>`;
      });
  const lines = md.replace(/\r\n/g, '\n').split('\n');
  let html = '';
  let list = null;
  const closeList = () => { if (list) { html += `</${list}>`; list = null; } };
  const isBreak = (l) =>
    /^\s*$/.test(l) || /^```/.test(l) || /^#{1,6}\s/.test(l) ||
    /^\s*[-*]\s+/.test(l) || /^\s*\d+\.\s+/.test(l) || /^\s*>/.test(l) || /^\s*---+\s*$/.test(l);
  for (let i = 0; i < lines.length;) {
    const line = lines[i];
    if (/^```/.test(line)) {
      i++; let code = '';
      while (i < lines.length && !/^```/.test(lines[i])) { code += lines[i] + '\n'; i++; }
      i++; closeList();
      html += `<pre><code>${esc(code)}</code></pre>`;
      continue;
    }
    if (/^\s*$/.test(line)) { closeList(); i++; continue; }
    let m;
    if ((m = line.match(/^(#{1,6})\s+(.*)$/))) {
      closeList();
      const lvl = Math.min(6, m[1].length + 2); // '#' -> h3 to fit the panel
      html += `<h${lvl}>${inline(m[2])}</h${lvl}>`; i++; continue;
    }
    if (/^\s*---+\s*$/.test(line)) { closeList(); html += '<hr>'; i++; continue; }
    if ((m = line.match(/^\s*>\s?(.*)$/))) { closeList(); html += `<blockquote>${inline(m[1])}</blockquote>`; i++; continue; }
    if ((m = line.match(/^\s*[-*]\s+(.*)$/))) {
      if (list !== 'ul') { closeList(); html += '<ul>'; list = 'ul'; }
      html += `<li>${inline(m[1])}</li>`; i++; continue;
    }
    if ((m = line.match(/^\s*\d+\.\s+(.*)$/))) {
      if (list !== 'ol') { closeList(); html += '<ol>'; list = 'ol'; }
      html += `<li>${inline(m[1])}</li>`; i++; continue;
    }
    closeList();
    let para = line; i++;
    while (i < lines.length && !isBreak(lines[i])) { para += ' ' + lines[i]; i++; }
    html += `<p>${inline(para)}</p>`;
  }
  closeList();
  return html;
}

// Allowlist HTML sanitizer for the rich-text lab notes (contenteditable round-trips
// through innerHTML). Notes are the author's own, but stored HTML re-executes on
// every load — a planted <img onerror> or <svg onload> would be a persistent
// self-XSS firing in an authenticated session. This keeps formatting tags and
// drops everything executable: scripts, event handlers, javascript: URLs, forms,
// frames, and style attributes. Requires a DOM (browser); in Node it returns the
// input unchanged so unit tests can still import this module.
const RICH_TAGS = new Set(['p', 'br', 'b', 'i', 'u', 's', 'strong', 'em', 'code', 'pre',
  'ul', 'ol', 'li', 'blockquote', 'h1', 'h2', 'h3', 'a', 'span', 'div']);
const SAFE_IMG_SRC = /^(https?:|data:image\/(png|jpeg|gif|webp);)/i;
const SAFE_HREF = /^(https?:|mailto:)/i;
// Normalize an attribute value for scheme checks: entities/whitespace can smuggle
// `javascript&#58;…` past a naive prefix test (the browser decodes before acting).
function normScheme(v) {
  return String(v).replace(/&#x?[\da-f0-9]+;?/gi, '').replace(/\s+/g, '');
}
function isDangerousUrl(v) {
  const n = normScheme(v);
  return /^javascript:/i.test(n) || (/^data:/i.test(n) && !/^data:image\/(png|jpeg|gif|webp);/i.test(n));
}
// Pure-string first layer: kills the classic payloads deterministically (fully
// unit-testable in Node). The browser DOM allowlist pass below is authoritative
// for anything structural (namespaces, nesting, unclosed tags).
export function stripRichPayloads(html) {
  let s = String(html ?? '');
  for (const tag of ['script', 'style', 'iframe', 'object', 'embed', 'link', 'meta', 'base', 'frame', 'frameset', 'form', 'input', 'button', 'select', 'textarea']) {
    s = s.replace(new RegExp(`<${tag}[\\s>][\\s\\S]*?<\\/${tag}\\s*>`, 'gi'), '');
    s = s.replace(new RegExp(`<\\/?${tag}(\\s[^>]*)?\\/?>`, 'gi'), '');
  }
  s = s.replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, ''); // event handlers
  s = s.replace(/((?:href|src|srcset|xlink:href))\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, (m, attr, raw) => {
    const v = (raw[0] === '"' || raw[0] === "'") ? raw.slice(1, -1) : raw;
    return isDangerousUrl(v) ? `${attr}="#"` : m;
  });
  return s;
}
function cleanRichAttrs(doc, el) {
  const tag = el.tagName.toLowerCase();
  for (const attr of [...el.attributes]) {
    const name = attr.name.toLowerCase();
    const val = attr.value.trim();
    if (name.startsWith('on')) { el.removeAttribute(attr.name); continue; } // event handlers
    if (tag === 'a' && name === 'href') {
      if (!SAFE_HREF.test(val)) el.removeAttribute(attr.name);
      continue;
    }
    if (tag === 'img' && (name === 'src' || name === 'srcset')) {
      if (!SAFE_IMG_SRC.test(val)) el.removeAttribute(attr.name);
      continue;
    }
    if (tag === 'img' && (name === 'alt' || name === 'width' || name === 'height')) continue;
    el.removeAttribute(attr.name); // style, class, id, form attrs, … — formatting survives via tags
  }
  if (tag === 'a' && el.hasAttribute('href')) {
    el.setAttribute('target', '_blank');
    el.setAttribute('rel', 'noopener');
  }
}
function cleanRichTree(doc, node) {
  for (const child of [...node.childNodes]) {
    if (child.nodeType === 8) { child.remove(); continue; } // comments
    if (child.nodeType !== 1) continue; // keep text
    const tag = child.tagName.toLowerCase();
    if (!RICH_TAGS.has(tag) && tag !== 'img') {
      const moved = [...child.childNodes]; // unwrap: drop tag, keep content
      child.replaceWith(...moved);
      for (const m of moved) {
        if (m.nodeType === 8) m.remove();
        else if (m.nodeType === 1) { cleanRichAttrs(doc, m); cleanRichTree(doc, m); }
      }
      continue;
    }
    cleanRichAttrs(doc, child);
    cleanRichTree(doc, child);
  }
}
export function sanitizeRichHtml(html) {
  const pre = stripRichPayloads(html); // string layer first (payloads gone even before parsing)
  if (typeof document === 'undefined' || typeof DOMParser === 'undefined') return pre;
  const doc = new DOMParser().parseFromString(`<div>${pre}</div>`, 'text/html');
  const root = doc.body.firstElementChild || doc.body;
  cleanRichTree(doc, root);
  return root.innerHTML;
}
