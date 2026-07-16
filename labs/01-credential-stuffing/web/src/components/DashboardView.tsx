import { useState } from 'react';
import type { Me } from '../api';

type View = 'dashboard' | 'documents' | 'payroll' | 'directory' | 'settings';
const NAV: [View, string][] = [
  ['dashboard', 'Dashboard'],
  ['documents', 'Documents'],
  ['payroll', 'Payroll'],
  ['directory', 'Directory'],
  ['settings', 'Settings'],
];

export default function DashboardView({ me, onLogout }: { me: Me; onLogout: () => void }) {
  const [view, setView] = useState<View>('dashboard');
  const initials = me.displayName
    .split(' ')
    .map((p) => p[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();

  return (
    <div className="grid min-h-screen lg:grid-cols-[220px_1fr]">
      {/* ── Sidebar ── */}
      <aside className="hidden flex-col border-r border-white/5 bg-ink-900/70 p-5 lg:flex">
        <button onClick={() => setView('dashboard')} className="flex items-center gap-2.5">
          <span className="grid h-8 w-8 place-items-center rounded-lg bg-brand text-sm font-bold text-white">C</span>
          <span className="font-semibold text-white">CorpPortal</span>
        </button>
        <nav className="mt-8 space-y-1 text-sm">
          {NAV.map(([id, label]) => (
            <button
              key={id}
              onClick={() => setView(id)}
              className={`block w-full rounded-lg px-3 py-2 text-left transition ${
                view === id ? 'bg-brand/15 font-medium text-white' : 'text-slate-400 hover:bg-white/5 hover:text-slate-200'
              }`}
            >
              {label}
            </button>
          ))}
        </nav>
        <div className="mt-auto flex items-center gap-2.5 rounded-lg border border-white/5 bg-white/[0.02] p-2.5">
          <span className="grid h-8 w-8 place-items-center rounded-full bg-ink-700 text-xs font-semibold text-slate-200">
            {initials}
          </span>
          <div className="min-w-0">
            <p className="truncate text-xs font-medium text-slate-200">{me.displayName}</p>
            <p className="truncate text-[11px] text-slate-500">{me.email}</p>
          </div>
        </div>
      </aside>

      {/* ── Main ── */}
      <main className="px-6 py-8 sm:px-10">
        <header className="flex items-center justify-between">
          <div>
            <p className="text-sm text-slate-500">{view === 'dashboard' ? 'Welcome back' : 'CorpPortal'}</p>
            <h1 className="text-2xl font-semibold capitalize text-white">
              {view === 'dashboard' ? me.displayName : view}
            </h1>
          </div>
          <button
            onClick={onLogout}
            className="rounded-lg border border-white/10 bg-white/[0.03] px-3.5 py-2 text-sm text-slate-300 transition hover:bg-white/[0.07]"
          >
            Log out
          </button>
        </header>

        {/* Mobile nav (sidebar is hidden below lg) */}
        <nav className="mt-5 flex flex-wrap gap-1.5 lg:hidden">
          {NAV.map(([id, label]) => (
            <button
              key={id}
              onClick={() => setView(id)}
              className={`rounded-lg px-3 py-1.5 text-xs transition ${
                view === id ? 'bg-brand/15 font-medium text-white' : 'text-slate-400 hover:bg-white/5'
              }`}
            >
              {label}
            </button>
          ))}
        </nav>

        {view === 'dashboard' && <DashboardBody me={me} />}
        {view === 'documents' && <DocumentsBody />}
        {view === 'payroll' && <PayrollBody />}
        {view === 'directory' && <DirectoryBody me={me} />}
        {view === 'settings' && <SettingsBody me={me} />}
      </main>
    </div>
  );
}

function DashboardBody({ me }: { me: Me }) {
  return (
    <>
      <section className="mt-8 grid gap-4 sm:grid-cols-3">
        {[
          ['Next payslip', 'Jul 31', 'Direct deposit'],
          ['PTO balance', '14 days', 'Accrued this year'],
          ['Open tasks', '3', 'Due this week'],
        ].map(([t, v, s]) => (
          <div key={t} className="rounded-xl border border-white/5 bg-ink-850/60 p-5">
            <p className="text-xs uppercase tracking-wide text-slate-500">{t}</p>
            <p className="mt-2 text-2xl font-semibold text-white">{v}</p>
            <p className="mt-1 text-xs text-slate-500">{s}</p>
          </div>
        ))}
      </section>

      <section className="mt-6 rounded-xl border border-white/5 bg-ink-850/60 p-5">
        <p className="text-sm font-semibold text-white">Recent activity</p>
        <ul className="mt-3 space-y-2.5 text-sm">
          {[
            ['Signed in from a new device', 'Just now'],
            ['Payslip for June published', 'Jul 1'],
            ['Benefits enrollment opened', 'Jun 28'],
          ].map(([t, w]) => (
            <li key={t} className="flex items-center justify-between">
              <span className="text-slate-300">{t}</span>
              <span className="text-xs text-slate-500">{w}</span>
            </li>
          ))}
        </ul>
      </section>

      {me.flag ? (
        <FlagCard flag={me.flag} />
      ) : (
        <div className="mt-6 rounded-xl border border-white/5 bg-ink-850/60 p-6 text-sm text-slate-400">
          No sensitive data is associated with this account.
        </div>
      )}
    </>
  );
}

function DocumentsBody() {
  const files = [
    ['Employment_Contract.pdf', 'PDF', '248 KB', 'Mar 2, 2024'],
    ['Q2_Handbook.pdf', 'PDF', '1.1 MB', 'Apr 14, 2025'],
    ['Expense_Policy.docx', 'DOCX', '86 KB', 'Jan 9, 2025'],
    ['Security_Awareness.pptx', 'PPTX', '4.3 MB', 'Feb 20, 2025'],
    ['W2_2024.pdf', 'PDF', '112 KB', 'Jan 31, 2025'],
  ];
  return (
    <div className="mt-8 overflow-hidden rounded-xl border border-white/5 bg-ink-850/60">
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b border-white/5 text-left text-xs uppercase tracking-wide text-slate-500">
            <th className="px-5 py-3 font-medium">Name</th>
            <th className="px-5 py-3 font-medium">Type</th>
            <th className="px-5 py-3 font-medium">Size</th>
            <th className="px-5 py-3 font-medium">Modified</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-white/5">
          {files.map(([n, t, s, d]) => (
            <tr key={n} className="transition hover:bg-white/[0.02]">
              <td className="px-5 py-3 font-medium text-slate-200">{n}</td>
              <td className="px-5 py-3 text-slate-400">{t}</td>
              <td className="px-5 py-3 text-slate-400">{s}</td>
              <td className="px-5 py-3 text-slate-400">{d}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function PayrollBody() {
  const slips = [
    ['July 2025', '$5,420.00', 'Scheduled'],
    ['June 2025', '$5,420.00', 'Paid'],
    ['May 2025', '$5,300.00', 'Paid'],
    ['April 2025', '$5,300.00', 'Paid'],
  ];
  return (
    <>
      <div className="mt-8 grid gap-4 sm:grid-cols-2">
        <div className="rounded-xl border border-white/5 bg-ink-850/60 p-5">
          <p className="text-xs uppercase tracking-wide text-slate-500">Year to date</p>
          <p className="mt-2 text-2xl font-semibold text-white">$37,160.00</p>
        </div>
        <div className="rounded-xl border border-white/5 bg-ink-850/60 p-5">
          <p className="text-xs uppercase tracking-wide text-slate-500">Next deposit</p>
          <p className="mt-2 text-2xl font-semibold text-white">Jul 31</p>
        </div>
      </div>
      <div className="mt-6 overflow-hidden rounded-xl border border-white/5 bg-ink-850/60">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-white/5 text-left text-xs uppercase tracking-wide text-slate-500">
              <th className="px-5 py-3 font-medium">Period</th>
              <th className="px-5 py-3 font-medium">Net pay</th>
              <th className="px-5 py-3 font-medium">Status</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-white/5">
            {slips.map(([p, a, st]) => (
              <tr key={p} className="transition hover:bg-white/[0.02]">
                <td className="px-5 py-3 font-medium text-slate-200">{p}</td>
                <td className="px-5 py-3 text-slate-300">{a}</td>
                <td className="px-5 py-3">
                  <span className={`rounded-full px-2 py-0.5 text-[11px] ${st === 'Paid' ? 'bg-emerald-500/15 text-emerald-300' : 'bg-amber-500/15 text-amber-300'}`}>{st}</span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

function DirectoryBody({ me }: { me: Me }) {
  const people = [
    ['Priya Nair', 'Engineering Manager', 'p.nair@corp.local'],
    ['Marcus Webb', 'Security Analyst', 'm.webb@corp.local'],
    ['Dana Ito', 'People Ops Lead', 'd.ito@corp.local'],
    ['Sam Okoro', 'Finance', 's.okoro@corp.local'],
    [me.displayName, 'You', me.email],
  ];
  return (
    <div className="mt-8 grid gap-4 sm:grid-cols-2">
      {people.map(([n, role, email]) => (
        <div key={email} className="flex items-center gap-3 rounded-xl border border-white/5 bg-ink-850/60 p-4">
          <span className="grid h-10 w-10 place-items-center rounded-full bg-ink-700 text-xs font-semibold text-slate-200">
            {n.split(' ').map((p) => p[0]).join('').slice(0, 2).toUpperCase()}
          </span>
          <div className="min-w-0">
            <p className="truncate text-sm font-medium text-slate-200">{n}</p>
            <p className="truncate text-xs text-slate-500">{role} · {email}</p>
          </div>
        </div>
      ))}
    </div>
  );
}

function SettingsBody({ me }: { me: Me }) {
  const [saved, setSaved] = useState(false);
  return (
    <form onSubmit={(e) => { e.preventDefault(); setSaved(true); setTimeout(() => setSaved(false), 1500); }} className="mt-8 max-w-lg space-y-5">
      <div className="rounded-xl border border-white/5 bg-ink-850/60 p-5">
        <p className="text-sm font-semibold text-white">Profile</p>
        <div className="mt-4 space-y-4">
          <label className="block">
            <span className="mb-1.5 block text-xs uppercase tracking-wide text-slate-500">Display name</span>
            <input defaultValue={me.displayName} className={inputCls} />
          </label>
          <label className="block">
            <span className="mb-1.5 block text-xs uppercase tracking-wide text-slate-500">Email</span>
            <input defaultValue={me.email} className={inputCls} />
          </label>
        </div>
      </div>
      <div className="rounded-xl border border-white/5 bg-ink-850/60 p-5">
        <p className="text-sm font-semibold text-white">Security</p>
        <label className="mt-4 flex items-center justify-between text-sm text-slate-300">
          Two-factor authentication
          <span className="rounded-full bg-white/5 px-2 py-0.5 text-[11px] text-slate-400">Not enabled</span>
        </label>
      </div>
      <div className="flex items-center gap-3">
        <button type="submit" className="rounded-lg bg-brand px-5 py-2.5 text-sm font-semibold text-white transition hover:bg-brand-soft">
          Save changes
        </button>
        {saved && <span className="text-sm text-emerald-300">Saved ✓</span>}
      </div>
    </form>
  );
}

const inputCls =
  'w-full rounded-lg border border-white/10 bg-ink-900 px-3.5 py-2.5 text-sm text-slate-100 outline-none transition focus:border-brand focus:ring-2 focus:ring-brand/30';

function FlagCard({ flag }: { flag: string }) {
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
      <div className="flex items-center gap-2 border-b border-brand/20 px-6 py-3">
        <span className="grid h-6 w-6 place-items-center rounded-md bg-emerald-500/20 text-emerald-300">✓</span>
        <h2 className="text-sm font-semibold text-white">Access granted — protected value exposed</h2>
      </div>
      <div className="p-6">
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
          flag into the lab's <span className="font-semibold">Submit</span> box to score
          your points and mark the lab complete. This page only reveals the flag —
          ZAP-LABS validates it.
        </p>
      </div>
    </section>
  );
}
