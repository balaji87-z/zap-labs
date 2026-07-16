import { useState } from 'react';
import type { Session } from '../api';

const MESSAGES = [
  {
    id: 'sec',
    from: 'Security',
    subject: 'Your account recovery key',
    preview: 'Store this protected value somewhere safe — do not share it.',
    time: '09:12',
    protectedMsg: true,
  },
  { id: 'hr', from: 'People Ops', subject: 'Q3 benefits enrollment is open', preview: 'Review your elections before the 31st.', time: 'Tue' },
  { id: 'it', from: 'IT Helpdesk', subject: 'Scheduled maintenance this weekend', preview: 'Webmail will be briefly unavailable Sat 02:00–03:00.', time: 'Mon' },
  { id: 'pay', from: 'Payroll', subject: 'July payslip available', preview: 'Your latest payslip is ready to view.', time: 'Jul 1' },
];

type Folder = 'inbox' | 'sent' | 'drafts' | 'archive' | 'spam';
const FOLDERS: [Folder, string, number][] = [
  ['inbox', 'Inbox', MESSAGES.length],
  ['sent', 'Sent', 0],
  ['drafts', 'Drafts', 0],
  ['archive', 'Archive', 0],
  ['spam', 'Spam', 0],
];

export default function InboxView({ session, onLogout }: { session: Session; onLogout: () => void }) {
  const [folder, setFolder] = useState<Folder>('inbox');
  const [openId, setOpenId] = useState('sec');
  const open = MESSAGES.find((m) => m.id === openId)!;

  return (
    <div className="grid min-h-screen grid-rows-[auto_1fr]">
      {/* ── Top bar ── */}
      <header className="flex items-center justify-between border-b border-white/5 bg-ink-900/70 px-5 py-3">
        <div className="flex items-center gap-2.5">
          <span className="grid h-8 w-8 place-items-center rounded-lg bg-brand text-white">
            <svg viewBox="0 0 24 24" className="h-4 w-4" fill="currentColor">
              <path d="M3 6.5A1.5 1.5 0 014.5 5h15A1.5 1.5 0 0121 6.5v11a1.5 1.5 0 01-1.5 1.5h-15A1.5 1.5 0 013 17.5zm2.2.5l6.8 4.9L18.8 7z" />
            </svg>
          </span>
          <span className="font-semibold text-white">MailBox</span>
          <span className="ml-2 rounded-full bg-emerald-500/15 px-2 py-0.5 text-[11px] font-medium text-emerald-300">
            Signed in · admin
          </span>
        </div>
        <div className="flex items-center gap-3">
          <span className="hidden text-sm text-slate-400 sm:block">{session.user}</span>
          <button
            onClick={onLogout}
            className="rounded-lg border border-white/10 bg-white/[0.03] px-3.5 py-2 text-sm text-slate-300 transition hover:bg-white/[0.07]"
          >
            Log out
          </button>
        </div>
      </header>

      {/* ── Folder rail · message list · reading pane ── */}
      <div className="grid lg:grid-cols-[180px_300px_1fr]">
        {/* Folder rail */}
        <nav className="hidden flex-col border-r border-white/5 bg-ink-900/60 p-3 lg:flex">
          <button className="mb-3 rounded-lg bg-brand px-3 py-2 text-sm font-semibold text-white transition hover:bg-brand-soft">
            Compose
          </button>
          {FOLDERS.map(([id, label, count]) => (
            <button
              key={id}
              onClick={() => setFolder(id)}
              className={`flex items-center justify-between rounded-lg px-3 py-2 text-sm transition ${
                folder === id ? 'bg-brand/15 font-medium text-white' : 'text-slate-400 hover:bg-white/5 hover:text-slate-200'
              }`}
            >
              {label}
              {count > 0 && <span className="rounded-full bg-white/10 px-1.5 text-[11px] text-slate-300">{count}</span>}
            </button>
          ))}
        </nav>

        {/* Message list */}
        <nav className="border-r border-white/5 bg-ink-900/40">
          <div className="px-4 py-3 text-xs font-semibold uppercase tracking-wide text-slate-500 capitalize">{folder}</div>
          {folder === 'inbox' ? (
            <ul>
              {MESSAGES.map((m) => (
                <li key={m.id}>
                  <button
                    onClick={() => setOpenId(m.id)}
                    className={`flex w-full flex-col gap-0.5 border-l-2 px-4 py-3 text-left transition ${
                      openId === m.id ? 'border-brand bg-brand/10' : 'border-transparent hover:bg-white/[0.03]'
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <span className="flex items-center gap-1.5 text-sm font-medium text-slate-200">
                        {m.protectedMsg && <span className="text-amber-300">🔒</span>}
                        {m.from}
                      </span>
                      <span className="text-[11px] text-slate-500">{m.time}</span>
                    </div>
                    <span className="truncate text-sm text-slate-300">{m.subject}</span>
                    <span className="truncate text-xs text-slate-500">{m.preview}</span>
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="px-4 py-10 text-center text-sm text-slate-500 capitalize">No messages in {folder}.</p>
          )}
        </nav>

        {/* Reading pane */}
        <main className="px-6 py-8 sm:px-10">
          {folder !== 'inbox' ? (
            <div className="grid h-full place-items-center text-sm text-slate-500">
              Select a message to read it.
            </div>
          ) : (
            <div className="mx-auto max-w-2xl">
              <h1 className="text-xl font-semibold text-white">{open.subject}</h1>
              <div className="mt-2 flex items-center gap-2 text-sm text-slate-500">
                <span className="font-medium text-slate-300">{open.from}</span>
                <span>·</span>
                <span>to {session.user}</span>
                <span>·</span>
                <span>{open.time}</span>
              </div>

              {open.protectedMsg && session.flag ? (
                <FlagMessage flag={session.flag} />
              ) : (
                <p className="mt-6 leading-relaxed text-slate-300">{open.preview}</p>
              )}
            </div>
          )}
        </main>
      </div>
    </div>
  );
}

function FlagMessage({ flag }: { flag: string }) {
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
    <div className="mt-6">
      <p className="leading-relaxed text-slate-300">
        You are reading the administrator's mailbox on a hijacked session. This message
        holds a protected recovery value:
      </p>
      <div className="mt-5 overflow-hidden rounded-xl border border-brand/30 bg-brand/[0.06]">
        <div className="flex items-center gap-2 border-b border-brand/20 px-5 py-3">
          <span className="grid h-6 w-6 place-items-center rounded-md bg-emerald-500/20 text-emerald-300">✓</span>
          <h2 className="text-sm font-semibold text-white">Protected value exposed</h2>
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
      </div>
    </div>
  );
}
