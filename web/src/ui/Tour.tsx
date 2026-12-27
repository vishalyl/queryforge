// Four steps, each asking the visitor to do one thing in the live scene. Doing it moves on.
import { useEffect, useRef, useState } from 'react';
import { clock, wake } from '../scene/live';
import { isPhone, useStore } from '../state/store';

const STOPS = [
  { do: 'Click any table to see its real first rows.', why: 'The glass is fuller the more rows a table holds.', at: 'hall' },
  { do: 'Drag a table somewhere else.', why: 'The channels are the keys that link tables. They follow.', at: 'hall' },
  { do: 'Press “An easy question”.', why: 'The AI writes SQL, and each part of it moves rows here.', at: 'bar' },
  { do: 'Point at a line of the SQL.', why: 'The tables and channels that line used light up.', at: 'sql' },
];

export function Tour() {
  const tour = useStore((s) => s.tour);
  const set = useStore((s) => s.set);
  const opened = useStore((s) => s.inspect != null);
  const ref = useRef<HTMLDivElement>(null);
  const [doneAt, setDoneAt] = useState<number | null>(null);

  useEffect(() => {
    if (tour == null) return;
    setDoneAt(null);
    ref.current?.focus();
    // The tour is about the visitor's own hands: a running replay is finished at once.
    if (tour === 0 && clock.playing) {
      clock.skip();
      wake();
    }
    // On a phone the thing to touch may be further down the page, or behind another tab.
    if (isPhone()) {
      if (tour === 3) document.querySelector<HTMLElement>('.phone-tabs button')?.click();
      const target = document.querySelector(tour === 0 ? '.scene' : tour === 2 ? '.tries' : '.phone-tabs');
      target?.scrollIntoView({ block: tour === 0 ? 'start' : 'center' });
    }
    const start = useStore.getState();
    const before = { inspect: start.inspect, layout: start.layout, key: start.run?.key };
    return useStore.subscribe((s) => {
      if (
        (tour === 0 && s.inspect && s.inspect !== before.inspect)
        || (tour === 1 && s.layout !== before.layout)
        || (tour === 2 && s.run && s.run.key !== before.key && (s.run.result || s.run.refusal || s.run.error))
        || (tour === 3 && s.hover?.kind === 'clause')
      ) setDoneAt(tour);
    });
  }, [tour]);

  if (tour == null) return null;
  const stop = STOPS[tour];
  const done = doneAt === tour;
  const words = isPhone() ? stop.do.replace(/^(Click|Press|Point at)/, 'Tap') : stop.do;
  const close = () => set({ tour: null });
  // Tables are dragged with a mouse only: a finger there scrolls the page.
  const stops = isPhone() ? [0, 2, 3] : [0, 1, 2, 3];
  const at = stops.indexOf(tour);
  const last = at + 1 >= stops.length;
  const next = () => (last ? close() : set({ tour: stops[at + 1], inspect: null, pin: null }));
  return (
    <div className={`tour at-${stop.at}${opened ? ' beside' : ''}`} role="dialog" aria-label={`Tour, step ${at + 1} of ${stops.length}`} tabIndex={-1} ref={ref}>
      <p className="step">Step {at + 1} of {stops.length}{done ? ' · done' : ''}</p>
      <p className="do">{words}</p>
      <p className="why">{stop.why}</p>
      <div>
        <button type="button" className={`tag-btn${done ? ' primary' : ''}`} onClick={next}>{last ? 'Finish' : done ? 'Next' : 'Skip step'}</button>
        <button type="button" className="quiet-btn" onClick={close}>End tour</button>
      </div>
    </div>
  );
}
