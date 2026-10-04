// Minimal toaster — quiet motion (opacity/transform only, ≤240 ms via kit
// tokens), aria-live polite, auto-dismiss.
import { createContext, useCallback, useContext, useRef, useState } from 'react';
import type { ReactNode } from 'react';

interface ToastItem { id: number; msg: string; kind: 'ok' | 'error' }

const Ctx = createContext<(msg: string, kind?: 'ok' | 'error') => void>(() => {});

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const nextId = useRef(1);

  const push = useCallback((msg: string, kind: 'ok' | 'error' = 'ok') => {
    const id = nextId.current++;
    setItems((list) => [...list.slice(-2), { id, msg, kind }]);
    window.setTimeout(() => {
      setItems((list) => list.filter((t) => t.id !== id));
    }, kind === 'error' ? 5000 : 3200);
  }, []);

  return (
    <Ctx.Provider value={push}>
      {children}
      <div className="toast-region" aria-live="polite" aria-atomic="false">
        {items.map((t) => (
          <div key={t.id} className={`toast show${t.kind === 'error' ? ' error' : ''}`} role="status">
            {t.msg}
          </div>
        ))}
      </div>
    </Ctx.Provider>
  );
}

export function useToast() {
  return useContext(Ctx);
}
