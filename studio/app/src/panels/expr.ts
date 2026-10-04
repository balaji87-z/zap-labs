// Inspector "=" expression fields (§10.6): a tiny, side-effect-free
// arithmetic evaluator — numbers (with k/K, M/meg, m, n, p suffixes),
// + - * / % and parentheses. Never eval(): unknown input is an inline
// error, not code.

export type ExprResult = { ok: true; value: number } | { ok: false; error: string };

const SUFFIX: Record<string, number> = {
  k: 1e3, K: 1e3, meg: 1e6, MEG: 1e6, M: 1e6,
  m: 1e-3, u: 1e-6, µ: 1e-6, n: 1e-9, p: 1e-12,
};

export function evalExpr(src: string): ExprResult {
  const text = src.trim().replace(/^=/, '').trim();
  if (!text) return { ok: false, error: 'Empty expression' };
  let i = 0;

  const ws = () => { while (i < text.length && /\s/.test(text[i])) i += 1; };

  function number(): number | null {
    ws();
    const start = i;
    while (i < text.length && /[0-9.]/.test(text[i])) i += 1;
    if (i === start) return null;
    let n = parseFloat(text.slice(start, i));
    if (Number.isNaN(n)) return null;
    ws();
    // unit suffix: k/K, M, meg, m, u, n, p — only when it ends the atom
    for (const suf of ['meg', 'MEG']) {
      if (text.startsWith(suf, i) && !/[a-zA-Z0-9]/.test(text[i + suf.length] || '')) {
        n *= SUFFIX[suf]; i += suf.length; return n;
      }
    }
    const c = text[i];
    if (c && /[a-zA-Zµ]/.test(c) && !/[a-zA-Z0-9]/.test(text[i + 1] || '') && SUFFIX[c] !== undefined) {
      n *= SUFFIX[c]; i += 1;
    }
    return n;
  }

  function atom(): number | null {
    ws();
    if (text[i] === '(') {
      i += 1;
      const v = expr();
      ws();
      if (text[i] !== ')') return null;
      i += 1;
      return v;
    }
    const neg = text[i] === '-' || text[i] === '+';
    if (neg) { const s = text[i]; i += 1; const v = atom(); return v === null ? null : (s === '-' ? -v : v); }
    return number();
  }

  function term(): number | null {
    let v = atom();
    if (v === null) return null;
    for (;;) {
      ws();
      const op = text[i];
      if (op !== '*' && op !== '/' && op !== '%') return v;
      i += 1;
      const r = atom();
      if (r === null) return null;
      if ((op === '/' || op === '%') && r === 0) return null;
      v = op === '*' ? v * r : op === '/' ? v / r : v % r;
    }
  }

  function expr(): number | null {
    let v = term();
    if (v === null) return null;
    for (;;) {
      ws();
      const op = text[i];
      if (op !== '+' && op !== '-') return v;
      i += 1;
      const r = term();
      if (r === null) return null;
      v = op === '+' ? v + r : v - r;
    }
  }

  const out = expr();
  ws();
  if (out === null || i < text.length || !Number.isFinite(out)) {
    return { ok: false, error: 'Invalid expression' };
  }
  return { ok: true, value: out };
}

// Trim floating noise for display ("30", "0.333333" not "0.33333333333").
export function fmtNum(n: number): string {
  if (Number.isInteger(n)) return String(n);
  return String(Math.round(n * 1e6) / 1e6);
}
