// Small popover menu for card overflow actions + avatar menu. Closes on
// outside press, Esc, or pick. Buttons keep their href-free <button> role so
// card links don't swallow them.
import { useEffect, useRef, useState } from 'react';

export interface MenuItem {
  key: string;
  label: string;
  danger?: boolean;
  disabled?: boolean;
  hint?: string;
  onPick?: () => void;
  href?: string;
}

interface Props {
  label: string;
  items: MenuItem[];
  align?: 'left' | 'right';
  trigger?: React.ReactNode;
  triggerClass?: string;
}

export default function OverflowMenu({ label, items, align = 'right', trigger, triggerClass }: Props) {
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (wrap.current && !wrap.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    window.addEventListener('pointerdown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('pointerdown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);

  return (
    <div className={`ovm wrap-${align}`} ref={wrap}>
      <button
        type="button"
        className={triggerClass || 'btn btn-ghost btn-icon'}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={label}
        title={label}
        onClick={(e) => { e.stopPropagation(); e.preventDefault(); setOpen((v) => !v); }}
      >
        {trigger ?? (
          <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true">
            <circle cx="12" cy="5" r="1.8" /><circle cx="12" cy="12" r="1.8" /><circle cx="12" cy="19" r="1.8" />
          </svg>
        )}
      </button>
      {open && (
        <div className="ovm-menu" role="menu" aria-label={label}>
          {items.map((item) => item.href ? (
            <a key={item.key} role="menuitem" className="ovm-item" href={item.href}
              onClick={(e) => { e.stopPropagation(); setOpen(false); if (item.onPick) { /* href wins */ } }}
            >
              <span>{item.label}</span>{item.hint ? <span className="ovm-hint mono">{item.hint}</span> : null}
            </a>
          ) : (
            <button
              key={item.key}
              role="menuitem"
              type="button"
              disabled={item.disabled}
              className={`ovm-item${item.danger ? ' danger' : ''}`}
              title={item.disabled ? item.hint : undefined}
              onClick={(e) => { e.stopPropagation(); e.preventDefault(); setOpen(false); item.onPick?.(); }}
            >
              <span>{item.label}</span>{item.hint ? <span className="ovm-hint mono">{item.hint}</span> : null}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
