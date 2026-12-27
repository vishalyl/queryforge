import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { clock, insets, wake } from './scene/live';
import { arrived } from './state/arrived';
import { AnswerCast } from './ui/AnswerCast';
import { isPhone, useStore } from './state/store';
import { Inspector, DropletTip, ScreenReader, ServerLost, UploadNotes } from './ui/Overlays';
import { Funnel } from './ui/Funnel';
import { Hero } from './ui/Hero';
import { focusQuestion, QuestionBar } from './ui/QuestionBar';
import { ResultPlate } from './ui/ResultPlate';
import { RightAnswer } from './ui/RightAnswer';
import { SqlPlate } from './ui/SqlPlate';
import { TopBar } from './ui/TopBar';
import { Tour } from './ui/Tour';
import { FlatMap } from './views/FlatMap';

const Hall = lazy(() => import('./scene/Hall'));
const Replay = lazy(() => import('./views/Replay'));
const HowItWorks = lazy(() => import('./views/HowItWorks'));

const hasWebGL = (() => {
  try {
    if (new URLSearchParams(location.search).has('flat')) return false;
    const gl = document.createElement('canvas').getContext('webgl2');
    gl?.getExtension('WEBGL_lose_context')?.loseContext();
    return !!gl;
  } catch {
    return false;
  }
})();

type PhoneTab = 'sql' | 'answer' | 'tables';

export default function App() {
  const view = useStore((s) => s.view);
  const reduced = useStore((s) => s.reducedMotion);
  const run = useStore((s) => s.run);
  const schema = useStore((s) => s.schema);
  const [tab, setTab] = useState<PhoneTab>('answer');
  const column = useRef<HTMLDivElement>(null);
  const bar = useRef<HTMLDivElement>(null);

  useEffect(() => void useStore.getState().init(), []);

  // The demo plays by itself only until the visitor does something.
  useEffect(() => {
    const touch = () => { if (!useStore.getState().touched) useStore.getState().set({ touched: true }); };
    addEventListener('pointerdown', touch, true);
    addEventListener('keydown', touch, true);
    return () => {
      removeEventListener('pointerdown', touch, true);
      removeEventListener('keydown', touch, true);
    };
  }, []);

  // The camera frames the hall in the space the plates leave free.
  const hasPour = useStore((s) => !!s.pour);
  useLayoutEffect(() => {
    const update = () => {
      const phone = isPhone();
      const filled = !!column.current?.querySelector('.sql-plate, .result-plate, .refusal, .failure');
      const right = !phone && filled ? column.current!.offsetWidth + 16 : 0;
      const dock = (bar.current?.offsetHeight ?? 130) + 18;
      const top = document.querySelector('.hero')?.getBoundingClientRect().bottom ?? 190;
      document.documentElement.style.setProperty('--side', `${right}px`);
      document.documentElement.style.setProperty('--dock', `${dock}px`);
      document.documentElement.style.setProperty('--hero', `${Math.round(top)}px`);
      Object.assign(insets, phone ? { left: 0, right: 0, top: 0, bottom: 0 } : { left: document.querySelector('.funnel') ? 196 : 4, right, top: top + 6, bottom: dock + 24 });
      wake();
    };
    update();
    const observer = new ResizeObserver(update);
    if (column.current) observer.observe(column.current);
    const hero = document.querySelector('.hero');
    if (hero) observer.observe(hero);
    if (bar.current) observer.observe(bar.current);
    const content = new MutationObserver(update);
    if (column.current) content.observe(column.current, { childList: true });
    addEventListener('resize', update);
    return () => {
      observer.disconnect();
      content.disconnect();
      removeEventListener('resize', update);
    };
  }, [view, hasPour]);

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      const typing = el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT';
      const s = useStore.getState();
      if (e.key === '/' && !typing) {
        e.preventDefault();
        focusQuestion();
      } else if (e.key === ' ' && !typing && el.tagName !== 'BUTTON' && el.getAttribute('role') !== 'button') {
        e.preventDefault();
        if (clock.playing) clock.skip();
        else s.replayPour();
      } else if (e.key === 'Escape') {
        s.set({ pin: null, hover: null, inspect: null, droplet: null, tour: null, listOpen: false, view: 'foundry' });
      }
    };
    addEventListener('keydown', key);
    return () => removeEventListener('keydown', key);
  }, []);

  // Dropping files anywhere turns the question bar into a charging hatch.
  const [dragging, setDragging] = useState(false);
  useEffect(() => {
    let depth = 0;
    const has = (e: DragEvent) => e.dataTransfer?.types.includes('Files');
    const enter = (e: DragEvent) => { if (has(e)) { depth++; setDragging(true); } };
    const leave = (e: DragEvent) => { if (has(e) && --depth <= 0) setDragging(false); };
    const over = (e: DragEvent) => { if (has(e)) e.preventDefault(); };
    const drop = (e: DragEvent) => {
      if (!has(e)) return;
      e.preventDefault();
      depth = 0;
      setDragging(false);
      const files = [...(e.dataTransfer?.files ?? [])];
      if (files.length) void useStore.getState().sendFiles(files);
    };
    addEventListener('dragenter', enter);
    addEventListener('dragleave', leave);
    addEventListener('dragover', over);
    addEventListener('drop', drop);
    return () => {
      removeEventListener('dragenter', enter);
      removeEventListener('dragleave', leave);
      removeEventListener('dragover', over);
      removeEventListener('drop', drop);
    };
  }, []);

  const sound = useStore((s) => s.sound);
  useEffect(() => {
    if (!sound) return;
    let stop: (() => void) | null = null;
    let cancelled = false;
    void import('./ui/sound').then((m) => { if (!cancelled) stop = m.startSound(); });
    return () => { cancelled = true; stop?.(); };
  }, [sound]);

  // On a phone there is one panel at a time: the SQL while the rows move, then the answer they make.
  const ready = useStore(arrived);
  useEffect(() => {
    if (ready && useStore.getState().tour !== 3) setTab('answer');
    else if (run?.text || run?.sql) setTab('sql');
  }, [run?.key, !!run?.text, !!run?.sql, ready]); // eslint-disable-line react-hooks/exhaustive-deps

  // The buttons sit below the hall on a phone: bring the question, and later its answer, back into the window.
  const asked = useRef<number | null>(null);
  useEffect(() => {
    const s = useStore.getState();
    // Only for a run the visitor started: the opening demo and the tour never move the page.
    if (run && !ready && s.touched && s.tour == null) asked.current = run.key;
    if (!run || asked.current !== run.key || !isPhone()) return;
    const later = setTimeout(() => {
      const question = document.querySelector('.asked')?.getBoundingClientRect();
      const answer = document.querySelector('.answer-cast')?.getBoundingClientRect();
      if (!question || (ready && answer && answer.top >= 0 && answer.bottom <= innerHeight && question.top >= 0)) return;
      scrollTo({ top: Math.max(0, scrollY + question.top - 8), behavior: reduced ? 'auto' : 'smooth' });
    }, 60);
    return () => clearTimeout(later);
  }, [run?.key, ready]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className={`app view-${view}${run ? ' has-run' : ''}${reduced ? ' reduced' : ''}`}>
      <a className="skip-link" href="#question">Skip to the question</a>
      <TopBar />
      <main className="stage" hidden={view !== 'foundry'}>
        <Hero />
        <Funnel />
        <UploadNotes />
        <div className="scene">
          {hasWebGL ? (
            <Suspense fallback={<p className="lighting">Lighting the furnaces…</p>}>
              <Hall />
            </Suspense>
          ) : <FlatMap />}
          <Inspector />
          <AnswerCast />
        </div>
        <div className={`question-dock${dragging ? ' hatch' : ''}`} ref={bar}>
          {dragging ? <p className="hatch-text">Drop a SQLite file or CSV files to charge the furnace</p> : <QuestionBar />}
        </div>
        <div className="phone-tabs" role="tablist" aria-label="Answer views">
          {(['sql', 'answer', 'tables'] as const).map((t) => (
            <button key={t} type="button" role="tab" aria-selected={tab === t} onClick={() => setTab(t)}>{t === 'sql' ? 'SQL' : t === 'answer' ? 'Answer' : 'Tables'}</button>
          ))}
        </div>
        <div className={`column tab-${tab}`} ref={column}>
          <SqlPlate />
          <ResultPlate />
          <RightAnswer />
          <section className="plate table-list">
            <h2>Tables</h2>
            <ul>
              {schema?.tables.map((t) => (
                <li key={t.name}>
                  <button type="button" onClick={() => useStore.getState().set({ inspect: t.name, pin: { kind: 'table', id: t.name } })}>
                    {t.name}<span>{t.rows.toLocaleString('en-US')} rows</span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        </div>
        <Tour />
      </main>
      {view === 'replay' && <Suspense fallback={<p className="lighting">Opening the furnaces…</p>}><Replay /></Suspense>}
      {view === 'how' && <Suspense fallback={<p className="lighting">Drawing the foundry…</p>}><HowItWorks /></Suspense>}
      <DropletTip />
      <ServerLost />
      <ScreenReader />
    </div>
  );
}
