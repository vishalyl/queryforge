// The signature moment in numbers: each stage counts down from the one before it as the rows pass.
import { useEffect, useRef, useState } from 'react';
import { funnel } from '../state/funnel';
import { fmt } from '../state/pour';
import { useStore } from '../state/store';

function Count({ from, to, still }: { from: number; to: number; still: boolean }) {
  const [value, setValue] = useState(still ? to : from);
  const start = useRef(from);
  useEffect(() => {
    if (still) return setValue(to);
    let frame = 0;
    const t0 = performance.now();
    const tick = (now: number) => {
      const f = Math.min(1, Math.max(0, now - t0) / 1100);
      setValue(Math.round(start.current + (to - start.current) * (1 - (1 - f) ** 3)));
      if (f < 1) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [to, still]);
  return <strong>{fmt(value)}</strong>;
}

export function Funnel() {
  const pour = useStore((s) => s.pour);
  const stepIndex = useStore((s) => s.stepIndex);
  const rows = useStore((s) => s.run?.result?.row_count ?? null);
  const key = useStore((s) => s.run?.key);
  const reduced = useStore((s) => s.reducedMotion);
  if (!pour) return null;
  const stages = funnel(pour, rows);
  if (stages.length < 2) return null;
  const top = Math.max(1, ...stages.map((s) => s.value));
  return (
    <ol className="funnel" aria-label="Rows at each step">
      {stages.map((s, i) => {
        const shown = stepIndex >= s.at;
        return (
          <li key={`${key}:${i}`} className={shown ? 'shown' : ''} aria-hidden={!shown}>
            {shown ? <Count from={i ? stages[i - 1].value : 0} to={s.value} still={reduced} /> : <strong>·</strong>}
            <span>{s.label}</span>
            {/* Length on a log scale, so that five rows can still be seen beside twenty thousand. */}
            <i style={{ width: shown ? `${Math.max(6, (Math.log10(s.value + 1) / Math.log10(top + 1)) * 100)}%` : 0 }} />
          </li>
        );
      })}
    </ol>
  );
}
