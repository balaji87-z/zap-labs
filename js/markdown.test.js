import { test } from 'node:test';
import assert from 'node:assert/strict';
import { escHtml, mdToHtml, stripRichPayloads, sanitizeRichHtml } from './markdown.js';

test('escHtml neutralizes all HTML metacharacters', () => {
  assert.equal(escHtml(`<script>"'&`), '&lt;script&gt;&quot;&#39;&amp;');
  assert.equal(escHtml(null), '');
  assert.equal(escHtml(42), '42');
});

test('mdToHtml renders headings, bold, and inline code', () => {
  const h = mdToHtml('# Title\n\nsome **bold** and `code` here');
  assert.match(h, /<h3>Title<\/h3>/);
  assert.match(h, /<strong>bold<\/strong>/);
  assert.match(h, /<code>code<\/code>/);
});

test('mdToHtml renders fenced code blocks and escapes their contents', () => {
  const h = mdToHtml('```\n<script>alert(1)</script>\n```');
  assert.match(h, /<pre><code>/);
  assert.match(h, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.doesNotMatch(h, /<script>/); // never emits a live tag
});

test('mdToHtml groups consecutive list items into one list', () => {
  const ul = mdToHtml('- a\n- b\n- c');
  assert.equal((ul.match(/<ul>/g) || []).length, 1);
  assert.equal((ul.match(/<li>/g) || []).length, 3);
  const ol = mdToHtml('1. one\n2. two');
  assert.match(ol, /<ol>.*<li>one<\/li>.*<li>two<\/li>.*<\/ol>/s);
});

test('mdToHtml links open safely in a new tab', () => {
  const h = mdToHtml('see [ZAP](https://example.test/x)');
  assert.match(h, /<a href="https:\/\/example\.test\/x" target="_blank" rel="noopener">ZAP<\/a>/);
});

test('mdToHtml neutralizes javascript:/data: links and quote breakouts', () => {
  assert.match(mdToHtml('[x](javascript:alert(1))'), /<code>x<\/code>/);
  assert.doesNotMatch(mdToHtml('[x](javascript:alert(1))'), /<a href/);
  assert.match(mdToHtml('[x](java&#x09;script:alert(1))'), /<code>x<\/code>/);
  assert.match(mdToHtml('[x](data:text/html,<b>y</b>)'), /<code>x<\/code>/);
  assert.match(mdToHtml('[x](https://a"onmouseover="b)'), /<code>x<\/code>/);
  assert.match(mdToHtml('[docs](/labs/1)'), /<a href="\/labs\/1"/); // relative links still work
});

test('mdToHtml renders blockquotes and horizontal rules', () => {
  assert.match(mdToHtml('> a note'), /<blockquote>a note<\/blockquote>/);
  assert.match(mdToHtml('---'), /<hr>/);
});

test('stripRichPayloads kills executable tags, handlers, and JS URLs', () => {
  const evil = `<p>hi</p><script>alert(1)</script><ScRiPt src=x></ScRiPt>` +
    `<img src=x onerror=alert(1)><svg onload=alert(2)><p onclick="evil()">x</p>` +
    `<a href="javascript:alert(3)">j</a><a href="java&#x09;script:alert(4)">e</a>` +
    `<a href="https://example.test/ok">ok</a><b>bold</b><!-- comment -->`;
  const s = stripRichPayloads(evil);
  assert.doesNotMatch(s, /<script/i);
  assert.doesNotMatch(s, /on(error|load|click)\s*=/i);
  assert.doesNotMatch(s, /javascript:/i);
  assert.doesNotMatch(s, /&#x09;/i);
  assert.match(s, /<p>hi<\/p>/); // formatting survives
  assert.match(s, /<b>bold<\/b>/);
  assert.match(s, /href="https:\/\/example\.test\/ok"/); // safe links survive
  assert.match(s, /href="#"/); // dangerous links neutered, tag kept
});

test('stripRichPayloads blocks data: URLs except safe images', () => {
  assert.match(stripRichPayloads('<a href="data:text/html,<script>alert(1)</script>">x</a>'), /href="#"/);
  assert.match(
    stripRichPayloads('<img src="data:image/png;base64,AAA">'),
    /src="data:image\/png;base64,AAA"/,
  );
  assert.match(stripRichPayloads('<img src="data:image/svg+xml,<svg onload=alert(1)>">'), /src="#"/);
});

test('sanitizeRichHtml degrades to the string layer without a DOM', () => {
  // Node has no DOMParser — must still strip payloads, never throw.
  const s = sanitizeRichHtml('<p>ok</p><img src=x onerror=alert(1)>');
  assert.doesNotMatch(s, /onerror/i);
  assert.match(s, /<p>ok<\/p>/);
});
