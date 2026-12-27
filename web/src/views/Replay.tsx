// The same question through three furnaces: untrained, after SFT, after GRPO. Every output is saved.
import { useEffect, useState, type ReactNode } from 'react';
import { api, Offline } from '../api/client';
import type { ReplayDetail, ReplayItem, ReplayStage, Training, Verdict } from '../api/types';
import { Grid } from '../charts/Charts';
import { Curve } from '../charts/Curve';
import { useStore } from '../state/store';
import { highlight } from '../ui/SqlText';
import { GateIcon, TickIcon, CloseIcon, WarnIcon } from '../ui/icons';

const STAGES = [
  { match: /^(base|untrain)/i, title: 'Before training', what: 'The AI as downloaded' },
  { match: /^sft/i, title: 'After studying examples', what: 'SFT: learned from questions with correct SQL' },
  { match: /grpo/i, title: 'After practice with rewards', what: 'GRPO: tried, ran its SQL, was scored' },
];
const VERDICTS: Record<Verdict, { word: string; icon: () => ReactNode }> = {
  correct: { word: 'Correct', icon: TickIcon },
  lucky: { word: 'Right by luck', icon: WarnIcon },
  wrong: { word: 'Wrong', icon: CloseIcon },
  error: { word: 'SQL error', icon: WarnIcon },
  // Every question here has an answer, so a refusal is a mistake.
  refused: { word: 'Refused, but there is an answer', icon: GateIcon },
};

const stageOf = (d: ReplayDetail | null, i: number) => d?.stages.find((s) => STAGES[i].match.test(s.stage)) ?? null;

export default function Replay() {
  const [items, setItems] = useState<ReplayItem[] | null>(null);
  const [all, setAll] = useState<ReplayDetail[]>([]);
  const [chosen, setChosen] = useState<string | null>(null);
  const [training, setTraining] = useState<Training | null>(null);
  const [altered, setAltered] = useState(false);
  const [failed, setFailed] = useState(false);

  // Asked again every 15 s, so that answers saved while the model trains appear by themselves.
  useEffect(() => {
    let live = true;
    let seen = '';
    const load = async () => {
      try {
        const [list, curves] = await Promise.all([api().replayList(), api().training()]);
        const details = await Promise.all(list.slice(0, 40).map((i) => api().replay(i.id)));
        if (!live) return;
        setFailed(false);
        const now = JSON.stringify([details, curves]);
        if (now === seen) return;
        seen = now;
        setItems(list);
        setTraining(curves);
        setAll(details);
        // Opens on a question that training changed; the row of tiles shows how every one of them went.
        const differs = details.find((d) => stageOf(d, 0)?.verdict !== 'correct' && d.stages.some((s) => s.verdict === 'correct'));
        setChosen((c) => (list.some((i) => i.id === c) ? c : (differs?.id ?? list[0]?.id ?? null)));
      } catch (e) {
        if (e instanceof Offline) useStore.getState().set({ online: false });
        if (live && !seen) setFailed(true);
      }
    };
    void load();
    const timer = setInterval(() => void load(), 15000);
    return () => { live = false; clearInterval(timer); };
  }, []);

  const detail = all.find((d) => d.id === chosen) ?? null;
  const right = STAGES.map((_, i) => all.filter((d) => stageOf(d, i)?.verdict === 'correct').length);
  const have = STAGES.map((_, i) => all.some((d) => stageOf(d, i)));
  const heading = !all.length ? 'Before and after training'
    : !have[1] && !have[2] ? 'So far: only the answers from before training'
    : !have[2] ? 'One question, before and after studying examples'
    : `Right on ${right[0]} of ${all.length} before training, ${right[2]} after`;
  const hasAltered = detail?.stages.some((s) => s.altered_result);
  const runs = [...new Set(detail?.stages.map((s) => s.run_id) ?? [])];
  const marks = STAGES.flatMap((s, i) => {
    const stage = stageOf(detail, i);
    return i === 2 && stage?.step != null ? [{ x: stage.step, label: s.title }] : [];
  });
  const sftStep = stageOf(detail, 1)?.step;

  return (
    <main className="sheet replay">
      <header>
        <h1>{heading}</h1>
        {all.length > 0 && <p className="note">Correct on these {all.length} questions: {STAGES.map((s, i) => `${s.title.toLowerCase()}: ${have[i] ? right[i] : 'no saved answers yet'}`).join(', ')}. {have[1] && have[2] && right[2] <= right[1] ? ' Practice with rewards did not add correct answers here.' : ''} A chosen set, not the benchmark score.</p>}
      </header>
      {failed && <p className="not-run">The replay could not be loaded.</p>}
      {items && !items.length && <p className="not-run">No saved answers yet. This page fills in by itself when the training run saves them.</p>}
      {items && items.length > 0 && (
        <>
          <div className="replay-controls">
            <label>
              <span>Question</span>
              <select value={chosen ?? ''} onChange={(e) => { setChosen(e.target.value); setAltered(false); }}>
                {items.map((i) => {
                  const d = all.find((x) => x.id === i.id);
                  const worse = d && stageOf(d, 0)?.verdict === 'correct' && stageOf(d, 2) && stageOf(d, 2)?.verdict !== 'correct';
                  const same = d && d.stages.length > 1 && d.stages.every((s) => s.verdict !== 'correct');
                  return <option key={i.id} value={i.id}>{worse ? '[got worse] ' : same ? '[training did not help] ' : ''}{i.question} · {i.database_id}</option>;
                })}
              </select>
            </label>
            {hasAltered && (
              <div className="switch" role="group" aria-label="Which data">
                <button type="button" aria-pressed={!altered} onClick={() => setAltered(false)}>Original data</button>
                <button type="button" aria-pressed={altered} onClick={() => setAltered(true)}>Altered data</button>
              </div>
            )}
          </div>
          <ol className="tiles" aria-label="Every question in this set, with its result at each stage">
            {items.map((i, n) => {
              const d = all.find((x) => x.id === i.id) ?? null;
              const went = STAGES.map((s, k) => { const v = stageOf(d, k)?.verdict; return { stage: s.title, v, word: v ? VERDICTS[v].word : 'not saved' }; });
              return (
                <li key={i.id}>
                  <button type="button" aria-pressed={i.id === chosen} aria-label={`Question ${n + 1}: ${i.question} ${went.map((w) => `${w.stage}: ${w.word}`).join(', ')}`}
                    onClick={() => { setChosen(i.id); setAltered(false); }}>
                    <span className="n">{n + 1}</span>
                    {went.map((w) => <span key={w.stage} className={`mark ${w.v ?? 'none'}`}>{w.v ? VERDICTS[w.v].icon() : '-'}</span>)}
                  </button>
                </li>
              );
            })}
          </ol>
          <p className="note tiles-key">Each tile is one question. Its marks, from top to bottom: before training, after studying examples, after practice with rewards.</p>
          {detail && (
            <>
              {detail.evidence && <p className="note">Hint given to every stage: {detail.evidence}</p>}
              <div className="furnaces">
                {STAGES.map((s, i) => <Furnace key={`${detail.id}:${s.title}`} title={s.title} what={s.what} stage={stageOf(detail, i)} altered={altered} />)}
              </div>
              <p className="stamp saved run-label">Saved outputs from run {runs.join(', ')}. Not generated live.</p>
              <details className="gold">
                <summary>The reference answer</summary>
                <pre className="sql">{highlight(detail.gold_sql)}</pre>
                <Grid result={detail.gold_result} />
              </details>
            </>
          )}
        </>
      )}
      {training && (
        <div className="curves">
          <Curve label="Studying: error while learning (lower is better)" points={training.sft.map((p) => ({ x: p.step, y: p.loss }))} marks={sftStep != null ? [{ x: sftStep, label: 'After SFT' }] : []} />
          <Curve label="Practice: score per try (higher is better)" points={training.grpo.map((p) => ({ x: p.step, y: p.reward }))} marks={marks} />
          {training.run_ids.length > 0 && <p className="note">Curves from {training.run_ids.join(', ')}.</p>}
        </div>
      )}
    </main>
  );
}

function Furnace({ title, what, stage, altered }: { title: string; what: string; stage: ReplayStage | null; altered: boolean }) {
  if (!stage) {
    return (
      <article className="furnace-col">
        <h2>{title}</h2>
        <p className="note">{what}</p>
        <p className="not-run">No saved answer yet. It appears here by itself once training saves it.</p>
      </article>
    );
  }
  const verdict = VERDICTS[stage.verdict];
  const cracked = altered && stage.verdict === 'lucky';
  const result = altered && stage.altered_result ? stage.altered_result : stage.result;
  const error = typeof stage.error === 'string' ? stage.error : stage.error?.message;
  return (
    <article className={`furnace-col ${stage.verdict}${cracked ? ' cracked' : ''}`}>
      <h2>{title}{stage.step != null && <small>step {stage.step}</small>}</h2>
      <p className="note">{what}</p>
      <Pour verdict={stage.verdict} />
      <p className={`verdict ${stage.verdict}`}><verdict.icon /> {verdict.word}</p>
      <pre className="sql">{stage.refused ? stage.output : highlight(stage.output)}</pre>
      {error && <p className="note">{error}</p>}
      {stage.verdict === 'lucky' && <p className="note">{altered ? 'On altered data the same SQL no longer matches the reference.' : 'The rows match here, but not on an altered copy of the data.'}</p>}
      {result && (result.row_count ? <Grid result={result} /> : <p className="note">No rows.</p>)}
    </article>
  );
}

/** A drawn crucible pouring into a mould. It fills with metal only when the SQL produced a result. */
function Pour({ verdict }: { verdict: Verdict }) {
  const flows = verdict === 'correct' || verdict === 'lucky' || verdict === 'wrong';
  return (
    <svg className={`pour-art${flows ? ' flows' : ''}`} viewBox="0 0 220 110" aria-hidden="true">
      <g transform="rotate(32 70 34)">
        <path d="M42 8 H98 L90 58 H50 Z" className="pot" />
        <path d="M47 26 H93 L89 54 H51 Z" className="molten" />
        <path d="M40 8 H100" className="lip" />
      </g>
      {flows && <path d="M96 52 Q126 58 130 90" className="stream" />}
      <path d="M96 84 L104 104 H172 L180 84" className="mould" />
      {flows && <rect x="106" y="90" width="64" height="12" className="fill" />}
      {verdict === 'refused' && <path d="M112 66 V96 M128 66 V96 M144 66 V96 M104 74 H152" className="gate" />}
      <path d="M140 84 L134 94 L146 98 L138 106" className="crack" />
    </svg>
  );
}
