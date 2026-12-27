import { useEffect, useRef, useState } from 'react';
import { useStore } from '../state/store';
import { PlayIcon, UploadIcon } from './icons';
import { Tries } from './Tries';

const PHASES: Record<string, string> = {
  sent: 'Sending the order…', loading_model: 'Loading the model. The first question takes longer.', queued: 'Waiting for another question to finish. This takes a minute at most.', generating: 'Writing SQL…',
  checking: 'Checking the SQL…', executing: 'Running the query…', tracing: 'Counting rows at each step…',
};

export const focusQuestion = () => document.getElementById('question')?.focus();

export function QuestionBar() {
  const examples = useStore((s) => s.examples);
  const run = useStore((s) => s.run);
  const schema = useStore((s) => s.schema);
  const health = useStore((s) => s.health);
  const upload = useStore((s) => s.upload);
  const dbId = useStore((s) => s.dbId);
  const databases = useStore((s) => s.databases);
  const [text, setText] = useState('');
  const [elapsed, setElapsed] = useState(0);
  const all = useStore((s) => s.listOpen);
  const setAll = (listOpen: boolean) => useStore.getState().set({ listOpen });
  const area = useRef<HTMLDivElement>(null);
  const file = useRef<HTMLInputElement>(null);
  const busy = run != null && run.phase !== 'done';
  const easy = useStore((s) => s.showcase.easy);
  // With an empty box, Ask asks the question shown in it.
  const suggested = (easy?.databaseId === dbId ? easy.example : null) ?? examples.find((x) => x.kind === 'answer') ?? null;
  const uploaded = databases.find((d) => d.id === dbId)?.source === 'upload';
  const model = health?.model.state;

  const open = all;

  // The list lies over the hall: a press anywhere else puts it away, and on a phone it is brought into view.
  useEffect(() => {
    if (!open) return;
    area.current?.querySelector('.examples')?.scrollIntoView({ block: 'nearest' });
    const outside = (e: PointerEvent) => { if (!area.current?.contains(e.target as Node)) useStore.getState().set({ listOpen: false }); };
    addEventListener('pointerdown', outside);
    return () => removeEventListener('pointerdown', outside);
  }, [open]);
  // Another database empties the box; the first one arriving must not eat what is already typed.
  const before = useRef(dbId);
  useEffect(() => {
    if (before.current && before.current !== dbId) setText('');
    before.current = dbId;
  }, [dbId]);
  useEffect(() => {
    if (run?.question) setText(run.question);
  }, [run?.key, run?.question]);
  useEffect(() => {
    if (!busy) return;
    setElapsed(0);
    const id = setInterval(() => setElapsed((x) => x + 1), 1000);
    return () => clearInterval(id);
  }, [busy, run?.key]);

  const status = run && busy
    ? run.phase === 'queued' && run.queuePosition
      ? `${run.queuePosition} ${run.queuePosition === 1 ? 'question' : 'questions'} ahead of yours`
      : PHASES[run.phase]
    : '';
  return (
    <div className="question-area">
      <Tries />
      <div className="bar-area" ref={area}>
      {open && (
        <ul className="examples" aria-label="Example questions on this database">
          {examples.map((x) => (
            <li key={x.id}>
              <button type="button" className={`example ${x.kind}`} onClick={() => { setAll(false); void useStore.getState().ask(x.question, x.id); }}>
                {x.question}
                {x.kind !== 'answer' && <em>{x.kind === 'refusal' ? 'cannot be answered' : 'the model gets this wrong'}</em>}
              </button>
            </li>
          ))}
        </ul>
      )}
      <form className="question-bar" onSubmit={(e) => { e.preventDefault(); (document.activeElement as HTMLElement | null)?.blur(); const typed = text.trim(); void useStore.getState().ask(typed || suggested?.question || '', typed ? null : suggested?.id); }}>
        <label htmlFor="question" className="sr-only">Your question</label>
        <input id="question" value={text} onFocus={(e) => e.target.select()}
          onMouseDown={(e) => {
            // The first click selects the old question, so that typing replaces it; the next one places the cursor.
            if (document.activeElement === e.currentTarget) return;
            e.preventDefault();
            e.currentTarget.focus();
          }} maxLength={500} autoComplete="off" onChange={(e) => setText(e.target.value)}
          placeholder={suggested ? suggested.question : uploaded ? `Ask something about ${schema?.title ?? 'your data'}` : `Ask ${schema?.title ?? 'the database'} a question`} />
        <button type="button" className="bar-btn" data-tip="Questions that come with this database" aria-expanded={open} disabled={!examples.length} onClick={() => setAll(!open)}>
          {open ? 'Hide examples' : 'More examples'}
        </button>
        <button type="button" className="bar-btn" data-tip="Ask about your own SQLite or CSV file. It stays on this computer" onClick={() => file.current?.click()}>
          <UploadIcon /> Your data
        </button>
        <input ref={file} type="file" hidden multiple accept=".sqlite,.sqlite3,.db,.csv"
          onChange={(e) => { const files = [...(e.target.files ?? [])]; if (files.length) void useStore.getState().sendFiles(files); e.target.value = ''; }} />
        {busy ? (
          <button type="button" className="tag-btn" onClick={() => useStore.getState().stop()}>Stop</button>
        ) : (
          <button type="submit" className="tag-btn primary" disabled={!schema || (!text.trim() && !suggested)}><PlayIcon /> Ask</button>
        )}
      </form>
      </div>
      <p className="status" role="status">
        {status && <><span className="furnace" aria-hidden="true" />{status} <span className="mono">{elapsed > 0 ? `${elapsed} s` : ''}</span></>}
        {!status && upload.busy && <><span className="furnace" aria-hidden="true" />Checking the file: type, integrity, tables, keys…</>}
        {!status && !upload.busy && upload.error && <span className="bad">{upload.error} Accepted: one SQLite file up to 50 MB, or 1 to 8 CSV files up to 20 MB together.</span>}
        {!status && !upload.busy && !upload.error && model === 'failed' && 'No model is loaded. Saved examples and editing the SQL still work.'}
        {!status && !upload.busy && !upload.error && model === 'stuck' && 'The model has stopped responding. Restart the app to ask live questions. Saved examples still work.'}
      </p>
    </div>
  );
}
