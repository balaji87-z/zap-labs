import { useState } from 'react';

// Canonical "you captured the flag" panel shared by every lab. When the exploit
// exposes a FLAG value, render <FlagBanner flag={flag} /> to give a consistent
// capture → copy → "submit in ZAP-LABS" experience. Style it with the lab's `brand`
// accent (set in tailwind.config.js).
export default function FlagBanner({
  flag,
  heading = 'Protected value exposed',
}: {
  flag: string;
  heading?: string;
}) {
  const [copied, setCopied] = useState(false);

  async function copy() {
    try {
      await navigator.clipboard.writeText(flag);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      /* clipboard may be blocked; the value is visible anyway */
    }
  }

  return (
    <section className="mt-6 overflow-hidden rounded-xl border border-brand/30 bg-brand/[0.06]">
      <div className="flex items-center gap-2 border-b border-brand/20 px-5 py-3">
        <span className="grid h-6 w-6 place-items-center rounded-md bg-emerald-500/20 text-emerald-300">✓</span>
        <h2 className="text-sm font-semibold text-white">{heading}</h2>
      </div>
      <div className="p-5">
        <p className="text-xs uppercase tracking-wide text-slate-400">Captured flag</p>
        <div className="mt-2 flex flex-col gap-3 sm:flex-row sm:items-center">
          <code className="flex-1 break-all rounded-lg border border-dashed border-brand/40 bg-ink-900 px-4 py-3 font-mono text-sm text-brand-soft">
            {flag}
          </code>
          <button
            onClick={copy}
            className="shrink-0 rounded-lg bg-brand px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-brand-soft"
          >
            {copied ? 'Copied!' : 'Copy flag'}
          </button>
        </div>
        <p className="mt-5 rounded-lg border border-white/5 bg-white/[0.02] px-4 py-3 text-sm leading-relaxed text-slate-300">
          <span className="font-semibold text-white">Next step:</span> return to{' '}
          <span className="font-semibold text-brand-soft">ZAP-LABS</span> and paste this
          flag into the lab's <span className="font-semibold">Submit</span> box to score.
          This page only reveals the flag — ZAP-LABS validates it.
        </p>
      </div>
    </section>
  );
}
