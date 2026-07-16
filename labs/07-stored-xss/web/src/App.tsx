import { useCallback, useEffect, useMemo, useState, type FormEvent, type ReactNode } from 'react';
import { comments, post, review, collected, type Message, type CollectedHit } from './api';
import FlagBanner from './components/FlagBanner';

type Tab = 'board' | 'moderator' | 'monitor';

const TABS: { id: Tab; label: string }[] = [
  { id: 'board', label: 'Message Board' },
  { id: 'moderator', label: 'Summon Moderator' },
  { id: 'monitor', label: 'Activity Monitor' },
];

const flagFrom = (s: string): string | null => (s.match(/FLAG\{[^}]+\}/) || [null])[0];

export default function App() {
  const [tab, setTab] = useState<Tab>('board');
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
          <span className="grid h-9 w-9 place-items-center rounded-lg bg-brand font-extrabold text-ink-950">C</span>
          <div className="mr-auto">
            <div className="font-semibold text-white">
              Chat<span className="text-brand-soft">ter</span>
            </div>
            <div className="text-xs text-slate-500">Community message board</div>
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
        {tab === 'board' && <Board />}
        {tab === 'moderator' && <SummonModerator />}
        {tab === 'monitor' && <ActivityMonitor hits={hits} flag={capturedFlag} onRefresh={refresh} />}
      </main>
    </div>
  );
}

function Card({ children }: { children: ReactNode }) {
  return <div className="rounded-2xl border border-ink-700/70 bg-ink-900/50 p-6">{children}</div>;
}

function Board() {
  const [author, setAuthor] = useState('');
  const [message, setMessage] = useState('');
  const [feed, setFeed] = useState<Message[]>([]);
  const [status, setStatus] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => setFeed(await comments()), []);
  useEffect(() => {
    void load();
  }, [load]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!message.trim()) return;
    setBusy(true);
    setStatus(null);
    const r = await post(author.trim() || 'anonymous', message);
    setBusy(false);
    if (r.ok) {
      setMessage('');
      setStatus('Posted — your message is now on the board (#' + r.id + ').');
      void load();
    } else {
      setStatus('Could not post your message.');
    }
  }

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-2xl font-semibold text-white">Message board</h1>
        <p className="mt-1 text-sm text-slate-400">
          Leave a public message. Posts are stored and later reviewed by a moderator.
        </p>
      </div>

      <Card>
        <form onSubmit={submit} className="space-y-3">
          <input
            value={author}
            onChange={(e) => setAuthor(e.target.value)}
            placeholder="Your name (optional)"
            className="w-full rounded-lg border border-ink-600 bg-ink-950 px-4 py-2.5 text-sm text-white outline-none focus:border-brand"
          />
          <textarea
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            placeholder="Write a message for the board…"
            rows={3}
            className="w-full rounded-lg border border-ink-600 bg-ink-950 px-4 py-2.5 text-sm text-white outline-none focus:border-brand"
          />
          <div className="flex items-center gap-3">
            <button
              disabled={busy}
              className="rounded-lg bg-brand px-5 py-2.5 text-sm font-semibold text-ink-950 transition hover:bg-brand-soft disabled:opacity-60"
            >
              {busy ? 'Posting…' : 'Post message'}
            </button>
            <a
              href="/board"
              target="_blank"
              rel="noreferrer"
              className="text-xs font-medium text-brand-soft underline"
            >
              Open the moderator's board view ↗
            </a>
          </div>
        </form>
        {status && (
          <p className="mt-4 rounded-lg border border-ink-700 bg-ink-950/60 px-4 py-3 text-sm text-slate-300">{status}</p>
        )}
      </Card>

      <div className="space-y-3">
        <p className="text-xs uppercase tracking-wide text-slate-500">
          {feed.length} message{feed.length === 1 ? '' : 's'}
        </p>
        {feed
          .slice()
          .reverse()
          .map((m) => (
            <article key={m.id} className="rounded-xl border border-ink-700/70 bg-ink-900/50 p-4">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold text-white">{m.author}</h3>
                <span className="font-mono text-[11px] text-slate-500">#{m.id}</span>
              </div>
              {/* React auto-escapes this — the in-app feed is intentionally NOT the sink. */}
              <p className="mt-1 whitespace-pre-wrap break-words text-sm text-slate-300">{m.body}</p>
            </article>
          ))}
      </div>
    </div>
  );
}

function SummonModerator() {
  const [status, setStatus] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function summon() {
    setBusy(true);
    setStatus(null);
    const r = await review();
    setBusy(false);
    setStatus(r.ok ? r.message || 'A moderator has reviewed the queue.' : 'Could not reach a moderator.');
  }

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-2xl font-semibold text-white">Summon a moderator</h1>
        <p className="mt-1 text-sm text-slate-400">
          Moderators periodically open the <span className="font-mono text-brand-soft">/board</span> queue to review
          every stored message. They are signed in to their console while they browse.
        </p>
      </div>
      <Card>
        <p className="text-sm text-slate-300">
          Click below to request a review now. A moderator will open the board in their browser and read through the
          messages you (and everyone else) have posted.
        </p>
        <button
          onClick={summon}
          disabled={busy}
          className="mt-4 rounded-lg bg-brand px-5 py-2.5 text-sm font-semibold text-ink-950 transition hover:bg-brand-soft disabled:opacity-60"
        >
          {busy ? 'Notifying moderator…' : 'Request a review'}
        </button>
        {status && (
          <p className="mt-4 rounded-lg border border-ink-700 bg-ink-950/60 px-4 py-3 text-sm text-slate-300">{status}</p>
        )}
      </Card>
      <p className="text-xs text-slate-500">
        Tip: whatever a stored message does runs in the moderator's browser, not yours. Check the{' '}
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
          <p className="mt-1 text-sm text-slate-400">Beacons received from a moderator's browser (auto-refreshes).</p>
        </div>
        <button
          onClick={onRefresh}
          className="rounded-lg border border-ink-600 px-3 py-2 text-xs font-medium text-slate-300 hover:border-brand hover:text-white"
        >
          Refresh
        </button>
      </div>

      {flag && <FlagBanner flag={flag} heading="Moderator session cookie stolen via stored XSS" />}

      <Card>
        {hits.length === 0 ? (
          <p className="text-sm text-slate-500">
            Nothing captured yet. Post a message containing an XSS payload on the{' '}
            <span className="text-brand-soft">Message Board</span>, then use{' '}
            <span className="text-brand-soft">Summon Moderator</span> to make a moderator open the queue — the
            exfiltrated data will appear here.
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
