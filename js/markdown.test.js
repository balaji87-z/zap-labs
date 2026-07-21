import { test } from 'node:test';
import assert from 'node:assert/strict';
import { escHtml, mdToHtml } from './markdown.js';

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

test('mdToHtml renders blockquotes and horizontal rules', () => {
  assert.match(mdToHtml('> a note'), /<blockquote>a note<\/blockquote>/);
  assert.match(mdToHtml('---'), /<hr>/);
});
