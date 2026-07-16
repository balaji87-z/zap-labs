import { useCallback, useEffect, useMemo, useState, type FormEvent, type ReactNode } from 'react';
import { report, collected, type CollectedHit } from './api';
import FlagBanner from './components/FlagBanner';

type Tab = 'compose' | 'share' | 'monitor';

const TABS: { id: Tab; label: string }[] = [
  { id: 'compose', label: 'Compose' },
  { id: 'share', label: 'Share with Reviewer' },
  { id: 'monitor', label: 'Activity Monitor' },
];

const flagFrom = (s: string): string | null => (s.match(/FLAG\{[^}]+\}/) || [null])[0];

// Build the shareable link the way Driftpad does: the note rides in the URL fragment,
// so it is never sent to the server (that's what makes the sink DOM-based).
const linkFor = (note: string) => {
  const origin = typeof location !== 'undefined' ? location.origin : '';
  return `${origin}/view#${encodeURIComponent(note)}`;
};

export default function App() {
  const [tab, setTab] = useState<Tab>('compose');
  const [shareUrl, setShareUrl] = useState('');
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

  const sendToShare = (url: string) => {
    setShareUrl(url);
    setTab('share');
  };

  return (
    <div className="min-h-screen">
      <header className="border-b border-ink-700/70 bg-ink-900/40">
        <div className="mx-auto flex max-w-4xl items-center gap-3 px-6 py-4">
          <span className="grid h-9 w-9 place-items-center rounded-lg bg-brand font-extrabold text-ink-950">D</span>
          <div className="mr-auto">
            <div className="font-semibold text-white">
              Drift<span className="text-brand-soft">pad</span>
            </div>
            <div className="text-xs text-slate-500">Notes that live in the link</div>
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
        {tab === 'compose' && <Compose onShare={sendToShare} />}
        {tab === 'share' && <SharePanel url={shareUrl} setUrl={setShareUrl} />}
        {tab === 'monitor' && <ActivityMonitor hits={hits} flag={capturedFlag} onRefresh={refresh} />}
      </main>
    </div>
  );
}

function Card({ children }: { children: ReactNode }) {
  return <div className="rounded-2xl border border-ink-700/70 bg-ink-900/50 p-6">{children}</div>;
}

function Compose({ onShare }: { onShare: (url: string) => void }) {
  const [note, setNote] = useState('Hey — take a look at this draft and let me know what you think!');
  const [copied, setCopied] = useState(false);
  const link = note ? linkFor(note) : '';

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
        <h1 className="text-2xl font-semibold text-white">Compose a note</h1>
        <p className="mt-1 text-sm text-slate-400">
          Your note is packed into the link's <span className="font-mono text-brand-soft">#fragment</span> and rendered
          in the reader's browser — nothing is stored on our servers.
        </p>
      </div>

      <Card>
        <textarea
          value={note}
          onChange={(e) => setNote(e.target.value)}
          rows={4}
          placeholder="Write your note…"
          className="w-full rounded-lg border border-ink-600 bg-ink-950 px-4 py-2.5 text-sm text-white outline-none focus:border-brand"
        />
        <label className="mt-4 block text-xs uppercase tracking-wide text-slate-500">Shareable link</label>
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
              Preview ↗
            </a>
          </div>
        </div>
        <button
          onClick={() => link && onShare(link)}
          disabled={!link}
          className="mt-5 rounded-lg bg-brand px-5 py-2.5 text-sm font-semibold text-ink-950 transition hover:bg-brand-soft disabled:opacity-60"
        >
          Send to a reviewer →
        </button>
      </Card>
    </div>
  );
}

function SharePanel({ url, setUrl }: { url: string; setUrl: (u: string) => void }) {
  const [status, setStatus] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!url.trim()) return;
    setBusy(true);
    setStatus(null);
    const r = await report(url.trim());
    setBusy(false);
    setStatus(r.ok ? r.message || 'A reviewer has opened your link.' : 'Could not reach a reviewer.');
  }

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-2xl font-semibold text-white">Share with a reviewer</h1>
        <p className="mt-1 text-sm text-slate-400">
          Paste a Driftpad link and a reviewer will open it to read your note. Reviewers are signed in to their console
          while they browse.
        </p>
      </div>
      <Card>
        <form onSubmit={submit} className="space-y-3">
          <label className="block text-xs uppercase tracking-wide text-slate-500">Link to review</label>
          <input
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder="http://…/view#…"
            className="w-full rounded-lg border border-ink-600 bg-ink-950 px-4 py-2.5 font-mono text-sm text-white outline-none focus:border-brand"
          />
          <button
            disabled={busy}
            className="rounded-lg bg-brand px-5 py-2.5 text-sm font-semibold text-ink-950 transition hover:bg-brand-soft disabled:opacity-60"
          >
            {busy ? 'Contacting reviewer…' : 'Send to reviewer'}
          </button>
        </form>
        {status && <p className="mt-4 rounded-lg border border-ink-700 bg-ink-950/60 px-4 py-3 text-sm text-slate-300">{status}</p>}
      </Card>
      <p className="text-xs text-slate-500">
        Tip: the note is rendered by the reviewer's own browser from the link's fragment. Check the{' '}
        <span className="text-brand-soft">Activity Monitor</span> tab to see what their browser sends back.
      </p>
    </div>
  );
}

function ActivityMonitor({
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
          <h1 className="text-2xl font-semibold text-white">Activity monitor</h1>
          <p className="mt-1 text-sm text-slate-400">Beacons received from a reviewer's browser (auto-refreshes).</p>
        </div>
        <button
          onClick={onRefresh}
          className="rounded-lg border border-ink-600 px-3 py-2 text-xs font-medium text-slate-300 hover:border-brand hover:text-white"
        >
          Refresh
        </button>
      </div>

      {flag && <FlagBanner flag={flag} heading="Reviewer session cookie stolen via DOM XSS" />}

      <Card>
        {hits.length === 0 ? (
          <p className="text-sm text-slate-500">
            Nothing captured yet. Craft an XSS payload into a note's{' '}
            <span className="font-mono text-brand-soft">#fragment</span>, send the link from{' '}
            <span className="text-brand-soft">Share with Reviewer</span>, and the exfiltrated data will appear here.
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
