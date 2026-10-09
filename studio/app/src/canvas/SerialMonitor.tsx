// Serial monitor (plan §4.5a): the sketch's Serial output, printed live while
// the sim runs. The MCU worker posts each line the USART transmits (the same
// one the Arduino IDE shows); this panel renders the tail. Shown inside the
// Code view's rail so the program's output sits beside the program.
import { useEffect, useRef } from 'react';
import { useSim } from './simstore';

export default function SerialMonitor({ readOnly }: { readOnly?: boolean }) {
  const lines = useSim((s) => s.serialLines);
  const phase = useSim((s) => s.phase);
  const scroller = useRef<HTMLDivElement>(null);

  // stick to the newest line unless the user has scrolled up (reviewing history)
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
    if (nearBottom) el.scrollTop = el.scrollHeight;
  }, [lines]);

  if (readOnly) return null;

  return (
    <section className="serial-monitor" aria-label="Serial monitor">
      <div className="serial-monitor-head">
        <h2 className="serial-monitor-title">Serial monitor</h2>
        <span className="serial-monitor-state mono">
          {phase === 'running' ? 'live' : phase === 'paused' ? 'held' : 'idle'}
        </span>
      </div>
      <div className="serial-monitor-body mono" ref={scroller} role="log" aria-live="off">
        {lines.length === 0 ? (
          <p className="serial-monitor-empty">
            {phase === 'running' || phase === 'paused'
              ? 'No output yet — the program has not printed a line (Serial.begin at 9600 and a print block).'
              : 'Press ▶ Run — the sketch prints here while it runs.'}
          </p>
        ) : (
          lines.map((l, i) => <div key={i} className="serial-line">{l}</div>)
        )}
      </div>
      <p className="serial-monitor-note">
        The monitor prints <span className="mono">Serial.println</span> output at 9600 baud —
        add an <span className="mono">analogRead</span> block to log a live reading.
      </p>
    </section>
  );
}
