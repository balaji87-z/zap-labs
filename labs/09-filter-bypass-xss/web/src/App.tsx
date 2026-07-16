import { useCallback, useEffect, useMemo, useState, type FormEvent, type ReactNode } from 'react';
import { report, collected, type CollectedHit } from './api';
import FlagBanner from './components/FlagBanner';

type Tab = 'search' | 'report' | 'monitor';

const TABS: { id: Tab; label: string }[] = [
  { id: 'search', label: 'Help Center' },
  { id: 'report', label: 'Report to Admin' },
  { id: 'monitor', label: 'Threat Monitor' },
];

const flagFrom = (s: string): string | null => (s.match(/FLAG\{[^}]+\}/) || [null])[0];

// Build the reflected-search link Sentinel uses: the term rides in ?q=, gets inspected
// by the WAF, then reflected into the server-rendered results page (the sink).
const linkFor = (term: string) => {
  const origin = typeof location !== 'undefined' ? location.origin : '';
  return `${origin}/s?q=${encodeURIComponent(term)}`;
};

export default function App() {
  const [tab, setTab] = useState<Tab>('search');
  const [reportUrl, setReportUrl] = useState('');
  const [hits, setHits] = useState<CollectedHit[]>([]);

  // Poll the beacon listener so a captured flag surfaces without a manual refresh.
  const refresh = useCallback(async () => setHits(await collected()), []);
  useEffect(() => {
    void refresh();
    const t = setInterval(refresh, 2500);
    return () => clearInterval(t);
  }, [refresh]);

  const capturedFlag = useMemo(() => {
    for (const h of hits) {
      const f = flagFrom(h.value);
      if (f) return f;
    }
    return null;
  }, [hits]);

  const sendToReport = (url: string) => {
    setReportUrl(url);
    setTab('report');
  };

  return (
    <div className="min-h-screen">
      <header className="border-b border-ink-700/70 bg-ink-900/40">
        <div className="mx-auto flex max-w-4xl items-center gap-3 px-6 py-4">
          <span className="grid h-9 w-9 place-items-center rounded-lg bg-brand font-extrabold text-ink-950">S</span>
          <div className="mr-auto">
            <div className="font-semibold text-white">
              Senti<span className="text-brand-soft">nel</span>
            </div>
            <div className="text-xs text-slate-500">WAF-protected help center</div>
          </div>
          <span className="hidden rounded-full border border-ink-600 px-3 py-1 text-[11px] font-mono text-slate-400 sm:inline">
            🛡️ Sentinel WAF: active
          </span>
          {capturedFlag && (
            <button
              onClick={() => setTab('monitor')}
              className="rounded-full border border-emerald-500/40 bg-emerald-500/10 px-3 py-1 text-xs font-semibold text-emerald-300"
            >
              ● flag captured
            </button>
          )}
        </div>
        <nav className="mx-auto flex max-w-4xl gap-1 px-4">
          {TABS.map((t) => (
            <button
              key={t.id}
              onClick={() => setTab(t.id)}
              className={`relative px-4 py-2.5 text-sm font-medium transition ${
                tab === t.id ? 'text-white' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              {t.label}
              {tab === t.id && <span className="absolute inset-x-3 -bottom-px h-0.5 rounded bg-brand" />}
            </button>
          ))}
        </nav>
      </header>

      <main className="mx-auto max-w-4xl px-6 py-10">
        {tab === 'search' && <SearchPanel onReport={sendToReport} />}
        {tab === 'report' && <ReportPanel url={reportUrl} setUrl={setReportUrl} />}
        {tab === 'monitor' && <ThreatMonitor hits={hits} flag={capturedFlag} onRefresh={refresh} />}
      </main>
    </div>
  );
}

function Card({ children }: { children: ReactNode }) {
  return <div className="rounded-2xl border border-ink-700/70 bg-ink-900/50 p-6">{children}</div>;
}

function SearchPanel({ onReport }: { onReport: (url: string) => void }) {
  const [term, setTerm] = useState('reset my password');
  const [copied, setCopied] = useState(false);
  const link = term ? linkFor(term) : '';

  async function copy() {
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      /* clipboard may be blocked; the link is visible anyway */
    }
  }

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-2xl font-semibold text-white">Search the help center</h1>
        <p className="mt-1 text-sm text-slate-400">
          Your query is echoed back on the results page at{' '}
          <span className="font-mono text-brand-soft">/s?q=…</span>. Every request is first inspected by the{' '}
          <span className="text-brand-soft">Sentinel WAF</span> — craft a term that gets reflected as HTML and beats
          the filter.
        </p>
      </div>

      <Card>
        <label className="block text-xs uppercase tracking-wide text-slate-500">Search term</label>
        <input
          value={term}
          onChange={(e) => setTerm(e.target.value)}
          placeholder="Search help articles…"
          className="mt-1 w-full rounded-lg border border-ink-600 bg-ink-950 px-4 py-2.5 text-sm text-white outline-none focus:border-brand"
        />
        <label className="mt-4 block text-xs uppercase tracking-wide text-slate-500">Results link</label>
        <div className="mt-1 flex flex-col gap-2 sm:flex-row sm:items-center">
          <code className="flex-1 break-all rounded-lg border border-ink-700 bg-ink-950/60 px-3 py-2 font-mono text-xs text-brand-soft">
            {link || '—'}
          </code>
          <div className="flex gap-2">
            <button
              onClick={copy}
              disabled={!link}
              className="rounded-lg border border-ink-600 px-3 py-2 text-xs font-medium text-slate-300 hover:border-brand hover:text-white disabled:opacity-50"
            >
              {copied ? 'Copied!' : 'Copy'}
            </button>
            <a
              href={link || '#'}
              target="_blank"
              rel="noreferrer"
              className="rounded-lg border border-ink-600 px-3 py-2 text-xs font-medium text-slate-300 hover:border-brand hover:text-white"
            >
              Open results ↗
            </a>
          </div>
        </div>
        <button
          onClick={() => link && onReport(link)}
          disabled={!link}
          className="mt-5 rounded-lg bg-brand px-5 py-2.5 text-sm font-semibold text-ink-950 transition hover:bg-brand-soft disabled:opacity-60"
        >
          Report this result to an admin →
        </button>
      </Card>

      <p className="text-xs text-slate-500">
        Tip: open the results in a new tab and{' '}
        <span className="text-brand-soft">View Source</span> to see exactly how your term is reflected — and whether the
        WAF blocked it.
      </p>
    </div>
  );
}

function ReportPanel({ url, setUrl }: { url: string; setUrl: (u: string) => void }) {
  const [status, setStatus] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!url.trim()) return;
    setBusy(true);
    setStatus(null);
    const r = await report(url.trim());
    setBusy(false);
    setStatus(r.ok ? r.message || 'A support admin has opened your link.' : 'Could not reach an admin.');
  }

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-2xl font-semibold text-white">Report a result to an admin</h1>
        <p className="mt-1 text-sm text-slate-400">
          Flag a search result for review and a signed-in support admin will open it in their browser. Their session
          rides along while they look.
        </p>
      </div>
      <Card>
        <form onSubmit={submit} className="space-y-3">
          <label className="block text-xs uppercase tracking-wide text-slate-500">Results link to review</label>
          <input
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder="http://…/s?q=…"
            className="w-full rounded-lg border border-ink-600 bg-ink-950 px-4 py-2.5 font-mono text-sm text-white outline-none focus:border-brand"
          />
          <button
            disabled={busy}
            className="rounded-lg bg-brand px-5 py-2.5 text-sm font-semibold text-ink-950 transition hover:bg-brand-soft disabled:opacity-60"
          >
            {busy ? 'Contacting admin…' : 'Send to admin'}
          </button>
        </form>
        {status && <p className="mt-4 rounded-lg border border-ink-700 bg-ink-950/60 px-4 py-3 text-sm text-slate-300">{status}</p>}
      </Card>
      <p className="text-xs text-slate-500">
        The admin's browser renders your reflected term. If your payload beats the WAF, whatever it sends back shows up
        in the <span className="text-brand-soft">Threat Monitor</span> tab.
      </p>
    </div>
  );
}

function ThreatMonitor({
  hits,
  flag,
  onRefresh,
}: {
  hits: CollectedHit[];
  flag: string | null;
  onRefresh: () => void;
}) {
  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-semibold text-white">Threat monitor</h1>
          <p className="mt-1 text-sm text-slate-400">Beacons received from an admin's browser (auto-refreshes).</p>
        </div>
        <button
          onClick={onRefresh}
          className="rounded-lg border border-ink-600 px-3 py-2 text-xs font-medium text-slate-300 hover:border-brand hover:text-white"
        >
          Refresh
        </button>
      </div>

      {flag && <FlagBanner flag={flag} heading="Admin session cookie stolen via filter-bypass XSS" />}

      <Card>
        {hits.length === 0 ? (
          <p className="text-sm text-slate-500">
            Nothing captured yet. Craft a search term that slips past the Sentinel WAF and reflects as an executing
            payload, report the <span className="font-mono text-brand-soft">/s?q=…</span> link from{' '}
            <span className="text-brand-soft">Report to Admin</span>, and the exfiltrated data will appear here.
          </p>
        ) : (
          <ul className="space-y-2">
            {hits.map((h, i) => (
              <li key={i} className="flex items-start gap-3 rounded-lg border border-ink-700 bg-ink-950/60 px-4 py-3">
                <span className="mt-0.5 font-mono text-[11px] text-slate-500">{new Date(h.at).toLocaleTimeString()}</span>
                <code className="break-all font-mono text-sm text-brand-soft">{h.value}</code>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
