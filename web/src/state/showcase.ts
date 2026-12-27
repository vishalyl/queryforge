// The demo and the four "try this" buttons are chosen from real saved model outputs by running each
// one silently and looking at what happened. Nothing is written by hand.
import { api } from '../api/client';
import type { DatabaseInfo, Example, StreamEvent } from '../api/types';
import difficulty from '../data/difficulty.json';

export interface Pick {
  databaseId: string;
  example: Example;
  /** The recorded stream of a saved run; empty when the model has to be asked. */
  events: StreamEvent[];
}
export interface Showcase { easy: Pick | null; hard: Pick | null; none: Pick | null; wrong: Pick | null }
export const NO_SHOWCASE: Showcase = { easy: null, hard: null, none: null, wrong: null };

interface Tried extends Pick { ok: boolean; score: number }

/** How much there is to watch: joins and filters move metal, a chart with a few bars reads at a glance. */
export function scoreEvents(events: StreamEvent[]): { ok: boolean; score: number } {
  let ok = false;
  let score = 0;
  for (const e of events) {
    if (e.type === 'sql_final') for (const c of e.data.clauses) score += c.kind === 'join' ? 3 : c.kind === 'where' || c.kind === 'group' ? 2 : c.kind === 'limit' ? 1 : 0;
    if (e.type === 'result') {
      ok = e.data.row_count > 0 && e.data.rows.some((r) => r.some((v) => v !== null));
      if (e.data.row_count >= 2 && e.data.row_count <= 20) score += 1;
    }
    if (e.type === 'error' || e.type === 'refusal') return { ok: false, score };
  }
  return { ok, score };
}

async function record(databaseId: string, example: Example): Promise<Tried> {
  const events: StreamEvent[] = [];
  const limit = new AbortController();
  const timer = setTimeout(() => limit.abort(), 8000);
  try {
    await api().ask(
      { database_id: databaseId, question: example.question, ...(example.evidence ? { evidence: example.evidence } : {}), saved_example_id: example.id },
      (e) => events.push(e), limit.signal,
    );
  } finally {
    clearTimeout(timer);
  }
  return { databaseId, example, events, ...scoreEvents(events) };
}

const level = (id: string) => (difficulty as Record<string, string>)[id];

/**
 * Calls `onDemo` with the first saved run worth watching, as soon as there is one (at the latest after
 * the candidates have been tried), and resolves with the four buttons' choices.
 */
export async function buildShowcase(
  databases: DatabaseInfo[], preferred: string, examples: Example[], onDemo: (pick: Pick) => void, onEarly: (early: Showcase) => void,
): Promise<Showcase> {
  // The buttons for the database on screen work at once; saved runs replace them when they have been tried.
  const mine = examples.map((example) => ({ databaseId: preferred, example, events: [] }));
  const first = (test: (e: Example) => boolean): Pick | null => mine.find((x) => test(x.example)) ?? null;
  onEarly({
    easy: first((e) => e.kind === 'answer' && level(e.id) === 'simple'),
    hard: first((e) => e.kind === 'answer' && (level(e.id) === 'challenging' || level(e.id) === 'moderate')),
    none: first((e) => e.kind === 'refusal'),
    wrong: first((e) => e.kind === 'model_wrong'),
  });
  const tried: Tried[] = [];
  const attempt = async (x: { databaseId: string; example: Example }) => {
    try {
      tried.push(await record(x.databaseId, x.example));
    } catch {
      // One example that cannot be played is not a reason to stop.
    }
  };
  let demoSent = false;
  const offerBest = () => {
    const best = tried.filter((t) => t.ok && t.example.kind === 'answer').sort((a, b) => b.score - a.score)[0];
    if (demoSent || !best) return;
    demoSent = true;
    onDemo(best);
  };
  // Saved runs of the database on screen, all at once, so that the demo starts within seconds.
  await Promise.all(mine.filter((x) => x.example.has_saved_run && x.example.kind !== 'refusal').map(attempt));
  offerBest();
  // Other databases are listed only if this one has nothing for a button, and one at a time: a browser
  // allows few requests at once, and a visitor's question must not wait behind these.
  const all: { databaseId: string; example: Example }[] = [...mine];
  if (!mine.some((x) => x.example.kind === 'refusal') || !tried.some((t) => t.ok)) {
    for (const d of databases.filter((o) => o.source !== 'upload' && o.id !== preferred).slice(0, 4)) {
      const list = await api().examples(d.id).then((x) => x.map((example) => ({ databaseId: d.id, example })), () => []);
      all.push(...list);
      for (const x of list.filter((o) => o.example.has_saved_run && o.example.kind === 'answer').slice(0, 2)) await attempt(x);
      offerBest();
      if (all.some((x) => x.example.kind === 'refusal') && tried.some((t) => t.ok)) break;
    }
  }

  const good = tried.filter((t) => t.ok && t.example.kind === 'answer').sort((a, b) => a.score - b.score);

  // Where the benchmark gives an official difficulty it decides; otherwise the shape of the SQL does.
  const easy = good.find((t) => level(t.example.id) === 'simple') ?? good.find((t) => !level(t.example.id)) ?? null;
  const hard = [...good].reverse().find((t) => level(t.example.id) === 'challenging') ?? [...good].reverse().find((t) => t !== easy && t.score >= 4) ?? null;
  const refusal = all.find((x) => x.example.kind === 'refusal');
  const failed = tried.find((t) => t.example.kind === 'model_wrong') ?? tried.find((t) => t.events.some((e) => e.type === 'error'));
  const unsavedWrong = all.find((x) => x.example.kind === 'model_wrong');
  // With nothing recorded, the buttons ask the model live, chosen by the benchmark's own difficulty.
  const own = all.filter((x) => x.databaseId === preferred && x.example.kind === 'answer');
  const live = (...wanted: string[]): Pick | null => {
    const x = own.find((o) => wanted.includes(level(o.example.id) ?? ''));
    return x ? { ...x, events: [] } : null;
  };
  return {
    easy: easy ?? live('simple'), hard: hard ?? live('challenging', 'moderate'),
    none: refusal ? { ...refusal, events: [] } : null,
    wrong: failed ?? (unsavedWrong ? { ...unsavedWrong, events: [] } : null),
  };
}
