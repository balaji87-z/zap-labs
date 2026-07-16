import { useState } from 'react';
import { saveProfile, findSimilar, type Colleague } from '../api';

const FLAG_RE = /FLAG\{[^}]+\}/;
type Tab = 'directory' | 'teams' | 'help';
const NAV: [Tab, string][] = [
  ['directory', 'Directory'],
  ['teams', 'Teams'],
  ['help', 'Help'],
];

export default function DirectoryView() {
  const [tab, setTab] = useState<Tab>('directory');

  return (
    <div className="min-h-screen">
      <header className="sticky top-0 z-10 border-b border-white/5 bg-ink-900/80 backdrop-blur">
        <div className="mx-auto flex max-w-4xl items-center justify-between px-6 py-3.5">
          <button onClick={() => setTab('directory')} className="flex items-center gap-2.5">
            <span className="grid h-8 w-8 place-items-center rounded-lg bg-brand text-white">
              <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <circle cx="12" cy="8" r="4" /><path d="M4 20c0-4 4-6 8-6s8 2 8 6" />
              </svg>
            </span>
            <span className="text-lg font-semibold tracking-tight text-white">Rolodex</span>
          </button>
          <nav className="flex items-center gap-1">
            {NAV.map(([id, label]) => (
              <button
                key={id}
                onClick={() => setTab(id)}
                className={`rounded-lg px-3 py-1.5 text-sm transition ${
                  tab === id ? 'bg-white/10 font-medium text-white' : 'text-slate-400 hover:bg-white/5 hover:text-slate-200'
                }`}
              >
                {label}
              </button>
            ))}
          </nav>
        </div>
      </header>

      <main className="mx-auto max-w-4xl px-6 py-10">
        {tab === 'directory' && <DirectoryPanel />}
        {tab === 'teams' && <TeamsPanel />}
        {tab === 'help' && <HelpPanel />}
        <p className="mt-12 text-center text-[11px] text-slate-600">Rolodex · company staff directory</p>
      </main>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Directory — save a profile, then find colleagues "like you" (the sink)
// ─────────────────────────────────────────────────────────────────────────────
function DirectoryPanel() {
  const [displayName, setDisplayName] = useState('');
  const [title, setTitle] = useState('');
  const [saved, setSaved] = useState<{ id: number; username: string } | null>(null);
  const [saveErr, setSaveErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [colleagues, setColleagues] = useState<Colleague[] | null>(null);
  const [findErr, setFindErr] = useState<string | null>(null);
  const [findBusy, setFindBusy] = useState<'name' | 'title' | null>(null);

  async function onSave(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setSaveErr(null);
    setColleagues(null);
    setFindErr(null);
    const res = await saveProfile(displayName, title);
    setBusy(false);
    if (res.ok && res.id != null) setSaved({ id: res.id, username: res.username || '' });
    else { setSaved(null); setSaveErr(res.error || 'Could not save your profile.'); }
  }

  async function onFind(field: 'name' | 'title') {
    if (!saved) return;
    setFindBusy(field);
    setFindErr(null);
    const res = await findSimilar(saved.id, field);
    setFindBusy(null);
    setColleagues(res.colleagues);
    if (!res.ok) setFindErr(res.error || 'Lookup failed.');
  }

  const flag = colleagues?.map((c) => c.value).find((v) => FLAG_RE.test(v))?.match(FLAG_RE)?.[0] ?? null;

  return (
    <>
      <h1 className="text-2xl font-semibold text-white">Your directory profile</h1>
      <p className="mt-1 text-sm text-slate-400">
        Add yourself to the staff directory, then find colleagues who share your name or job title.
      </p>

      {/* Save profile (the STORE step) */}
      <form onSubmit={onSave} className="mt-6 grid gap-4 sm:grid-cols-2">
        <label className="block">
          <span className="mb-1.5 block text-xs uppercase tracking-wide text-slate-500">Display name</span>
          <input value={displayName} onChange={(e) => setDisplayName(e.target.value)} placeholder="e.g. Alex Kim" required autoComplete="off" spellCheck={false} className={inputCls} />
        </label>
        <label className="block">
          <span className="mb-1.5 block text-xs uppercase tracking-wide text-slate-500">Job title</span>
          <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Backend Engineer" autoComplete="off" spellCheck={false} className={inputCls} />
        </label>
        <div className="sm:col-span-2">
          <button type="submit" disabled={busy} className="flex items-center gap-2 rounded-lg bg-brand px-5 py-2.5 text-sm font-semibold text-black shadow-lg shadow-brand/20 transition hover:bg-brand-soft disabled:opacity-60">
            {busy && <span className="h-4 w-4 animate-spin rounded-full border-2 border-black/40 border-t-black" />}
            Save profile
          </button>
        </div>
      </form>

      {saveErr && (
        <div className="mt-4 rounded-lg border border-rose-500/30 bg-rose-500/10 px-4 py-3 font-mono text-xs text-rose-200">
          {saveErr}
        </div>
      )}

      {/* Find colleagues (the TRIGGER step) */}
      {saved && (
        <section className="mt-6 rounded-xl border border-white/5 bg-ink-850/60 p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm text-slate-300">
              Saved as <span className="font-mono text-brand-soft">{saved.username}</span> (record #{saved.id}). Find colleagues who match your…
            </p>
          </div>
          <div className="mt-4 flex flex-wrap gap-3">
            <button onClick={() => onFind('name')} disabled={findBusy !== null} className="rounded-lg border border-white/10 bg-white/[0.03] px-4 py-2 text-sm text-slate-200 transition hover:bg-white/[0.07] disabled:opacity-60">
              {findBusy === 'name' ? 'Searching…' : 'Same display name'}
            </button>
            <button onClick={() => onFind('title')} disabled={findBusy !== null} className="rounded-lg border border-white/10 bg-white/[0.03] px-4 py-2 text-sm text-slate-200 transition hover:bg-white/[0.07] disabled:opacity-60">
              {findBusy === 'title' ? 'Searching…' : 'Same job title'}
            </button>
          </div>
        </section>
      )}

      {findErr && (
        <div className="mt-6 rounded-lg border border-rose-500/30 bg-rose-500/10 px-4 py-3 font-mono text-xs text-rose-200">
          db error: {findErr}
        </div>
      )}

      {flag && <FlagBanner flag={flag} />}

      {colleagues && (
        <div className="mt-6">
          <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-500">
            Matching colleagues ({colleagues.length})
          </h2>
          {colleagues.length === 0 ? (
            <p className="mt-3 rounded-xl border border-white/5 bg-ink-850/40 px-5 py-4 text-sm text-slate-500">
              No colleagues matched.
            </p>
          ) : (
            <ul className="mt-3 grid gap-3 sm:grid-cols-2">
              {colleagues.map((c, i) => {
                const isFlag = FLAG_RE.test(c.value);
                return (
                  <li key={i} className={`flex items-center gap-3 rounded-xl border p-4 ${isFlag ? 'border-brand/50 bg-brand/[0.07]' : 'border-white/5 bg-ink-850/60'}`}>
                    <span className={`grid h-10 w-10 shrink-0 place-items-center rounded-full text-xs font-semibold ${isFlag ? 'bg-brand/20 text-brand-soft' : 'bg-ink-700 text-slate-200'}`}>
                      {isFlag ? '🔓' : c.username.replace(/[^a-z]/gi, '').slice(0, 2).toUpperCase()}
                    </span>
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium text-slate-200">{c.username}</p>
                      <p className={`truncate text-xs ${isFlag ? 'break-all font-mono text-brand-soft' : 'text-slate-500'}`}>{c.value}</p>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}
    </>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Teams — department overview (static)
// ─────────────────────────────────────────────────────────────────────────────
function TeamsPanel() {
  const teams = [
    ['Engineering', 42, 'Builds and runs the platform.'],
    ['Product & Design', 15, 'Shapes what we build and how it feels.'],
    ['Data', 9, 'Analytics, ML, and reporting.'],
    ['People Ops', 7, 'Hiring, benefits, and culture.'],
    ['Finance', 6, 'Budgets, payroll, and planning.'],
    ['Support', 18, 'Keeps customers happy.'],
  ] as const;
  return (
    <>
      <h1 className="text-2xl font-semibold text-white">Teams</h1>
      <p className="mt-1 text-sm text-slate-400">Departments across the company.</p>
      <div className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {teams.map(([name, n, desc]) => (
          <div key={name} className="rounded-xl border border-white/5 bg-ink-850/60 p-5">
            <p className="font-medium text-white">{name}</p>
            <p className="mt-1 text-2xl font-semibold text-brand-soft">{n}</p>
            <p className="mt-1 text-xs text-slate-500">{desc}</p>
          </div>
        ))}
      </div>
    </>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Help — FAQ
// ─────────────────────────────────────────────────────────────────────────────
const FAQ = [
  ['How do I appear in the directory?', 'Save a profile with your display name and job title on the Directory page.'],
  ['Who can see my profile?', 'Everyone in the company directory. Don’t put anything sensitive in your title.'],
  ['What does “find colleagues” do?', 'It looks up other people who share your exact display name or job title.'],
  ['How do I update my details?', 'Save the profile again with the new values.'],
] as const;
function HelpPanel() {
  const [open, setOpen] = useState<number | null>(0);
  return (
    <>
      <h1 className="text-2xl font-semibold text-white">Help</h1>
      <p className="mt-1 text-sm text-slate-400">Questions about your directory profile.</p>
      <div className="mt-6 space-y-2">
        {FAQ.map(([q, a], i) => (
          <div key={i} className="overflow-hidden rounded-xl border border-white/5 bg-ink-850/60">
            <button onClick={() => setOpen(open === i ? null : i)} className="flex w-full items-center justify-between px-5 py-3.5 text-left text-sm font-medium text-slate-200">
              {q}
              <span className={`text-slate-500 transition ${open === i ? 'rotate-45' : ''}`}>+</span>
            </button>
            {open === i && <p className="border-t border-white/5 px-5 py-3.5 text-sm text-slate-400">{a}</p>}
          </div>
        ))}
      </div>
    </>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
const inputCls =
  'w-full rounded-lg border border-white/10 bg-ink-850 px-3.5 py-2.5 text-sm text-slate-100 placeholder:text-slate-600 outline-none transition focus:border-brand focus:ring-2 focus:ring-brand/30';

function FlagBanner({ flag }: { flag: string }) {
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
        <h2 className="text-sm font-semibold text-white">Second-order injection fired — protected value extracted</h2>
      </div>
      <div className="p-5">
        <p className="text-xs uppercase tracking-wide text-slate-400">Captured flag</p>
        <div className="mt-2 flex flex-col gap-3 sm:flex-row sm:items-center">
          <code className="flex-1 break-all rounded-lg border border-dashed border-brand/40 bg-ink-900 px-4 py-3 font-mono text-sm text-brand-soft">
            {flag}
          </code>
          <button onClick={copy} className="shrink-0 rounded-lg bg-brand px-4 py-2.5 text-sm font-semibold text-black transition hover:bg-brand-soft">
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
