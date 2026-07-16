import { useState } from 'react';
import { fetchExample } from './api';
import FlagBanner from './components/FlagBanner';

// Minimal shell demonstrating the shared pieces (dark ink theme, brand accent,
// FlagBanner). Replace this with your lab's real UI.
export default function App() {
  const [flag, setFlag] = useState<string | null>(null);

  async function tryExample() {
    const res = await fetchExample(true);
    setFlag(res.flag);
  }

  return (
    <div className="mx-auto max-w-2xl px-6 py-16">
      <h1 className="text-2xl font-semibold text-white">ZAP-LABS Target — Template</h1>
      <p className="mt-2 text-sm text-slate-400">
        Copy <code className="font-mono text-brand-soft">labs/_template</code> to start a
        new lab. Wire the real vulnerability into the API and this UI.
      </p>

      <button
        onClick={tryExample}
        className="mt-6 rounded-lg bg-brand px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-brand-soft"
      >
        Run example
      </button>

      {flag && <FlagBanner flag={flag} />}
    </div>
  );
}
