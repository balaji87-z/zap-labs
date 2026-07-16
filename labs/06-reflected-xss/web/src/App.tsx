import { useCallback, useEffect, useMemo, useState, type FormEvent, type ReactNode } from 'react';
import { search, report, collected, type Article, type CollectedHit } from './api';
import FlagBanner from './components/FlagBanner';

type Tab = 'help' | 'kb' | 'report' | 'monitor';

const TABS: { id: Tab; label: string }[] = [
  { id: 'help', label: 'Help Center' },
  { id: 'kb', label: 'Knowledge Base' },
  { id: 'report', label: 'Share with Agent' },
  { id: 'monitor', label: 'Agent Monitor' },
];

const KB: Article[] = [
  { id: 'kb-101', title: 'Reset your password', body: 'Use the "Forgot password" link on the sign-in page to receive a reset email.' },
  { id: 'kb-118', title: 'Enable two-factor authentication', body: 'Open Settings → Security and add an authenticator app or a hardware key.' },
  { id: 'kb-204', title: 'Update billing details', body: 'Go to Billing → Payment methods to add or change a card. Invoices are emailed monthly.' },
  { id: 'kb-233', title: 'Invite a teammate', body: 'Admins can invite members from Settings → Team. Invites expire after 7 days.' },
  { id: 'kb-310', title: 'Export your data', body: 'Request a full export from Settings → Data. Large exports are delivered as a download link.' },
  { id: 'kb-402', title: 'Troubleshoot email delivery', body: 'If notifications are missing, check spam and confirm your address is verified.' },
];

const flagFrom = (s: string): string | null => (s.match(/FLAG\{[^}]+\}/) || [null])[0];

export default function App() {
  const [tab, setTab] = useState<Tab>('help');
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

  return (
    <div className="min-h-screen">
      <header className="border-b border-ink-700/70 bg-ink-900/40">
        <div className="mx-auto flex max-w-4xl items-center gap-3 px-6 py-4">
          <span className="grid h-9 w-9 place-items-center rounded-lg bg-brand font-extrabold text-ink-950">H</span>
          <div className="mr-auto">
            <div className="font-semibold text-white">
              Help<span className="text-brand-soft">Hub</span>
            </div>
            <div className="text-xs text-slate-500">Customer support portal</div>
          </div>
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
        {tab === 'help' && <HelpCenter />}
        {tab === 'kb' && <KnowledgeBase />}
        {tab === 'report' && <ReportPanel />}
        {tab === 'monitor' && <AgentMonitor hits={hits} flag={capturedFlag} onRefresh={refresh} />}
      </main>
    </div>
  );
}

function Card({ children }: { children: ReactNode }) {
  return <div className="rounded-2xl border border-ink-700/70 bg-ink-900/50 p-6">{children}</div>;
}

function HelpCenter() {
  const [q, setQ] = useState('');
  const [results, setResults] = useState<Article[]>([]);
  const [searched, setSearched] = useState(false);

  const doSearch = useCallback(async (term: string) => {
    setResults(await search(term));
    setSearched(true);
  }, []);

  const resultsUrl = `/search?q=${encodeURIComponent(q)}`;

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-2xl font-semibold text-white">How can we help?</h1>
        <p className="mt-1 text-sm text-slate-400">Search our articles, or open the shareable results page.</p>
      </div>

      <Card>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void doSearch(q);
          }}
          className="flex flex-col gap-3 sm:flex-row"
        >
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search articles… (e.g. password, billing)"
            className="flex-1 rounded-lg border border-ink-600 bg-ink-950 px-4 py-2.5 text-sm text-white outline-none focus:border-brand"
          />
          <button className="rounded-lg bg-brand px-5 py-2.5 text-sm font-semibold text-ink-950 transition hover:bg-brand-soft">
            Search
          </button>
        </form>
        <p className="mt-3 text-xs text-slate-500">
          Prefer a link you can share?{' '}
          <a href={resultsUrl} target="_blank" rel="noreferrer" className="font-medium text-brand-soft underline">
            Open the results page ↗
          </a>{' '}
          <span className="font-mono text-slate-600">{resultsUrl}</span>
        </p>
      </Card>

      {searched && (
        <div className="space-y-3">
          <p className="text-xs uppercase tracking-wide text-slate-500">
            {results.length} result{results.length === 1 ? '' : 's'}
          </p>
          {results.map((a) => (
            <ArticleRow key={a.id} a={a} />
          ))}
          {results.length === 0 && <p className="text-sm text-slate-500">No articles matched “{q}”.</p>}
        </div>
      )}
    </div>
  );
}

function KnowledgeBase() {
  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-2xl font-semibold text-white">Knowledge base</h1>
        <p className="mt-1 text-sm text-slate-400">Our most-read support articles.</p>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        {KB.map((a) => (
          <ArticleRow key={a.id} a={a} />
        ))}
      </div>
    </div>
  );
}

function ArticleRow({ a }: { a: Article }) {
  return (
    <article className="rounded-xl border border-ink-700/70 bg-ink-900/50 p-4">
      <h3 className="text-sm font-semibold text-white">{a.title}</h3>
      <p className="mt-1 text-sm text-slate-400">{a.body}</p>
      <span className="mt-2 inline-block font-mono text-[11px] text-brand-soft">{a.id}</span>
    </article>
  );
}

function ReportPanel() {
  const [url, setUrl] = useState('/search?q=');
  const [status, setStatus] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setStatus(null);
    const r = await report(url);
    setBusy(false);
    setStatus(r.ok ? r.message || 'A support agent has reviewed your link.' : 'Could not reach an agent.');
  }

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-2xl font-semibold text-white">Share a link with an agent</h1>
        <p className="mt-1 text-sm text-slate-400">
          Paste a support link and a HelpHub agent will open it to review your issue. Agents are signed in to their
          console while they browse.
        </p>
      </div>
      <Card>
        <form onSubmit={submit} className="space-y-3">
          <label className="block text-xs uppercase tracking-wide text-slate-500">Link to review</label>
          <input
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            className="w-full rounded-lg border border-ink-600 bg-ink-950 px-4 py-2.5 font-mono text-sm text-white outline-none focus:border-brand"
          />
          <button
            disabled={busy}
            className="rounded-lg bg-brand px-5 py-2.5 text-sm font-semibold text-ink-950 transition hover:bg-brand-soft disabled:opacity-60"
          >
            {busy ? 'Contacting agent…' : 'Send to agent'}
          </button>
        </form>
        {status && <p className="mt-4 rounded-lg border border-ink-700 bg-ink-950/60 px-4 py-3 text-sm text-slate-300">{status}</p>}
      </Card>
      <p className="text-xs text-slate-500">
        Tip: the agent opens same-origin links only. Check the <span className="text-brand-soft">Agent Monitor</span> tab
        to see what their browser sends back.
      </p>
    </div>
  );
}

function AgentMonitor({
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
          <h1 className="text-2xl font-semibold text-white">Agent activity monitor</h1>
          <p className="mt-1 text-sm text-slate-400">Beacons received from an agent’s browser (auto-refreshes).</p>
        </div>
        <button
          onClick={onRefresh}
          className="rounded-lg border border-ink-600 px-3 py-2 text-xs font-medium text-slate-300 hover:border-brand hover:text-white"
        >
          Refresh
        </button>
      </div>

      {flag && <FlagBanner flag={flag} heading="Agent session cookie stolen via XSS" />}

      <Card>
        {hits.length === 0 ? (
          <p className="text-sm text-slate-500">
            Nothing captured yet. Craft an XSS payload into a <span className="font-mono text-brand-soft">/search?q=</span>{' '}
            link, send it from <span className="text-brand-soft">Share with Agent</span>, and the exfiltrated data will
            appear here.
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
