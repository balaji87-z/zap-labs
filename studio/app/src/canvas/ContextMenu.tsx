// Canvas right-click menu (spec §10.9 — AI shortcuts). Empty canvas gets
// project-level AI prompts + Insert Comment; a part target gets part-level
// AI prompts + Lock/Duplicate. Every AI item is a predefined prompt handed to
// the Agent dock (P4d streams the reply). Reuses the kit's .ovm-menu skin;
// positioned fixed at the pointer and clamped to the viewport.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { CComp } from './model';

export interface CtxAction {
  key: string;
  label: string;
  hint?: string;
  sep?: boolean;
  disabled?: boolean;
  prompt?: string;   // AI item → predefined agent prompt
  onPick?: () => void;
}

interface Props {
  x: number;
  y: number;
  part: CComp | null;
  refdes: string;
  readOnly: boolean;
  onPrompt: (prompt: string) => void;
  onComment: (wx: number, wy: number) => void;
  onLock: (part: CComp) => void;
  onDuplicate: (part: CComp) => void;
  onClose: () => void;
  world: { x: number; y: number };
}

export default function ContextMenu({
  x, y, part, refdes, readOnly, onPrompt, onComment, onLock, onDuplicate, onClose, world,
}: Props) {
  const anchor = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ x, y });

  // Clamp to the viewport after the menu takes its shrink-to-fit size.
  useLayoutEffect(() => {
    const menu = anchor.current?.querySelector('.ovm-menu');
    if (!menu) return;
    const r = menu.getBoundingClientRect();
    const nx = Math.max(4, Math.min(x, window.innerWidth - r.width - 6));
    const ny = Math.max(4, Math.min(y, window.innerHeight - r.height - 6));
    setPos({ x: nx, y: ny });
  }, [x, y]);

  // Focus first item for keyboard use; Esc + outside press close.
  useEffect(() => {
    const first = anchor.current?.querySelector<HTMLElement>('.ovm-menu .ovm-item:not(:disabled)');
    first?.focus();
    const onDown = (e: PointerEvent) => {
      if (anchor.current && !anchor.current.contains(e.target as Node)) onClose();
    };
    window.addEventListener('pointerdown', onDown, true);
    return () => window.removeEventListener('pointerdown', onDown, true);
  }, [onClose]);

  const items: CtxAction[] = part
    ? [
      { key: 'ai-replace', label: 'Recommend replacement', hint: 'AI', prompt: `Recommend a replacement for ${refdes} (${part.name}) that keeps the key specs.` },
      { key: 'ai-values', label: 'Suggest values', hint: 'AI', prompt: `Suggest component values for ${refdes} (${part.name}) and justify each choice.` },
      { key: 'ai-conn', label: 'Check this part’s connections', hint: 'AI', prompt: `Check ${refdes} (${part.name})’s connections against its datasheet pinout.` },
      { key: 'sep1', label: '', sep: true },
      { key: 'lock', label: part.locked ? 'Unlock' : 'Lock', disabled: readOnly, hint: readOnly ? 'read-only' : '', onPick: () => onLock(part) },
      { key: 'dup', label: 'Duplicate', disabled: readOnly, hint: readOnly ? 'read-only' : '', onPick: () => onDuplicate(part) },
    ]
    : [
      { key: 'ai-explain', label: 'Explain this circuit', hint: 'AI', prompt: 'Explain this circuit: what it does, stage by stage, and the signal flow.' },
      { key: 'ai-decouple', label: 'Check decoupling', hint: 'AI', prompt: 'Check decoupling on this board: every IC needs its bypass caps — list the misses.' },
      { key: 'ai-boot', label: 'Check reset and boot pins', hint: 'AI', prompt: 'Check reset and boot pins: verify strapping, pull-ups and default levels.' },
      { key: 'ai-review', label: 'Review the whole design', hint: 'AI', prompt: 'Review the whole design for electrical and layout risks; rank findings by severity.' },
      { key: 'sep1', label: '', sep: true },
      { key: 'comment', label: 'Insert Comment', disabled: readOnly, hint: readOnly ? 'read-only' : 'C', onPick: () => onComment(world.x, world.y) },
    ];

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') { e.stopPropagation(); onClose(); return; }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const list = Array.from(
      anchor.current?.querySelectorAll<HTMLElement>('.ovm-menu .ovm-item:not(:disabled)') || [],
    );
    const i = list.indexOf(document.activeElement as HTMLElement);
    const next = e.key === 'ArrowDown' ? (i + 1) % list.length : (i - 1 + list.length) % list.length;
    list[next]?.focus();
  };

  return (
    <div
      ref={anchor}
      className="ovm ctx-anchor"
      style={{ position: 'fixed', left: pos.x, top: pos.y }}
      onKeyDown={onKeyDown}
    >
      <div className="ovm-menu" role="menu" aria-label={part ? `Actions for ${refdes}` : 'Canvas actions'}>
        {items.map((it) => it.sep ? (
          <div key={it.key} className="ctx-sep" role="separator" />
        ) : (
          <button
            key={it.key}
            type="button"
            role="menuitem"
            className={`ovm-item${it.prompt ? ' ctx-ai' : ''}`}
            disabled={it.disabled}
            title={it.disabled ? it.hint : it.prompt}
            onClick={() => {
              onClose();
              if (it.prompt) onPrompt(it.prompt);
              else it.onPick?.();
            }}
          >
            <span>{it.label}</span>
            {it.hint ? <span className="ovm-hint mono">{it.hint}</span> : null}
          </button>
        ))}
      </div>
    </div>
  );
}
