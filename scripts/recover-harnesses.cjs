#!/usr/bin/env node
// Recover wiped /tmp harness files by replaying write/edit tool inputs from
// the opencode session DB. For each target file: take the LATEST full write,
// then replay every subsequent successful-shaped edit (oldString→newString)
// in chronological order. Skips edits whose oldString no longer matches
// (intermediate failed attempts) with a warning.
// Usage: node scripts/recover-harnesses.cjs   (OPENCODE_DB overrides the session DB path)
const { DatabaseSync } = require('node:sqlite');
const fs = require('fs');

const FILES = [
  'scripts/studio-p3-verify.js',
  'scripts/studio-p4a-verify.js',
  'scripts/studio-p4b-verify.js',
  'scripts/studio-p4c-verify.js',
];

const db = new DatabaseSync(process.env.OPENCODE_DB || require('path').join(require('os').homedir(), '.local', 'share', 'opencode', 'opencode.db'), { readOnly: true });

// Collect file-ops in chronological message order.
const rows = db.prepare("SELECT id, data FROM session_message WHERE type='assistant' ORDER BY id").all();
const ops = new Map(); // path -> [{kind:'write'|'edit', content?, oldString?, newString?, replaceAll?}]
for (const r of rows) {
  try {
    const d = JSON.parse(r.data);
    const text = JSON.stringify(d);
    if (!text.includes('studio-p3-verify') && !text.includes('studio-p4a-verify')
      && !text.includes('studio-p4b-verify') && !text.includes('studio-p4c-verify')) continue;
    const walk = (o) => {
      if (!o || typeof o !== 'object') return;
      // tool part shape: { type:'tool', name:'write'|'edit'|..., state:{ input:{ path, ... } } }
      if (o.type === 'tool' && (o.name === 'write' || o.name === 'edit')) {
        const input = (o.state && o.state.input) || o.input;
        if (input && typeof input.path === 'string' && FILES.includes(input.path)) {
          if (o.name === 'write' && typeof input.content === 'string') {
            ops.get(input.path)?.push({ kind: 'write', content: input.content })
              ?? ops.set(input.path, [{ kind: 'write', content: input.content }]);
          } else if (o.name === 'edit' && typeof input.oldString === 'string' && typeof input.newString === 'string') {
            const list = ops.get(input.path) || [];
            list.push({ kind: 'edit', oldString: input.oldString, newString: input.newString, replaceAll: !!input.replaceAll });
            ops.set(input.path, list);
          }
        }
        return;
      }
      for (const k in o) walk(o[k]);
    };
    walk(d);
  } catch { /* row hosted a different shape */ }
}

for (const path of FILES) {
  const list = (ops.get(path) || []);
  // last write index
  let lastWrite = -1;
  list.forEach((op, i) => { if (op.kind === 'write') lastWrite = i; });
  if (lastWrite === -1) { console.log(`${path}: NO write found`); continue; }
  let content = list[lastWrite].content;
  let applied = 0, skipped = 0;
  for (let i = lastWrite + 1; i < list.length; i++) {
    const op = list[i];
    if (op.kind === 'write') { content = op.content; applied++; continue; }
    if (op.replaceAll) {
      const n = content.split(op.oldString).length - 1;
      if (n === 0) { console.log(`${path} edit#${i}: oldString not found (skip)`); skipped++; continue; }
      content = content.split(op.oldString).join(op.newString);
      applied++;
      continue;
    }
    const at = content.indexOf(op.oldString);
    if (at === -1) { console.log(`${path} edit#${i}: oldString not found (skip)`); skipped++; continue; }
    content = content.slice(0, at) + op.newString + content.slice(at + op.oldString.length);
    applied++;
  }
  fs.writeFileSync(path, content);
  console.log(`${path}: recovered (${content.length} chars, ${applied} ops applied, ${skipped} skipped)`);
}
