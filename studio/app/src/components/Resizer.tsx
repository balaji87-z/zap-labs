// Draggable + keyboard-adjustable separator between a dock and the canvas
// (P4a frame). Pointer capture keeps the drag alive outside the 5px strip;
// arrows nudge 16px, Shift+arrows 48px. Commits persist via the parent.
import { useRef } from 'react';

interface Props {
  side: 'left' | 'right';      // which dock this resizer controls
  slot: number;                // explicit grid column (layout stays stable when hidden)
  width: number;               // current dock width (for aria + keyboard math)
  min: number;
  max: number;
  onChange: (w: number) => void;  // during interaction
  onCommit: () => void;           // on release — parent persists current state
  label: string;
}

export default function Resizer({ side, slot, width, min, max, onChange, onCommit, label }: Props) {
  const drag = useRef<{ x: number; w: number } | null>(null);
  const sign = side === 'left' ? 1 : -1;   // left dock grows with +x, right shrinks
  const clamp = (v: number) => Math.min(max, Math.max(min, Math.round(v)));

  return (
    <div
      className="ws-resizer"
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuenow={width}
      aria-valuemin={min}
      aria-valuemax={max}
      tabIndex={0}
      style={{ gridColumn: slot }}
      onPointerDown={(e) => {
        (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
        drag.current = { x: e.clientX, w: width };
      }}
      onPointerMove={(e) => {
        if (!drag.current) return;
        onChange(clamp(drag.current.w + sign * (e.clientX - drag.current.x)));
      }}
      onPointerUp={() => { if (drag.current) { drag.current = null; onCommit(); } }}
      onPointerCancel={() => { if (drag.current) { drag.current = null; onCommit(); } }}
      onKeyDown={(e) => {
        if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
        e.preventDefault();
        const step = (e.shiftKey ? 48 : 16) * (e.key === 'ArrowRight' ? 1 : -1);
        onChange(clamp(width + sign * step));
        onCommit();
      }}
    />
  );
}
