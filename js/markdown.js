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
      .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, t, u) => `<a href="${u}" target="_blank" rel="noopener">${t}</a>`);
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
