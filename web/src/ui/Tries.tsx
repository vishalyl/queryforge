// Four ways to try to break it. Each is a real example; which one is chosen from saved model runs.
import { useStore } from '../state/store';
import type { Pick } from '../state/showcase';

const BUTTONS = [
  { id: 'easy', label: 'An easy question', tip: 'A simple question the model has to turn into SQL' },
  { id: 'hard', label: 'A hard question', tip: 'A question that needs several tables or steps' },
  { id: 'none', label: 'Ask what the data can’t answer', tip: 'Asks for something the tables do not hold. The right reply is to say so' },
  { id: 'wrong', label: 'Watch the AI get it wrong', tip: 'A recorded mistake of the model, shown as it happened' },
] as const;

export function Tries() {
  const showcase = useStore((s) => s.showcase);
  return (
    <div className="tries" role="group" aria-label="Try one">
      <span className="tries-title">Try one:</span>
      {BUTTONS.map((b) => {
        const pick: Pick | null = showcase[b.id];
        const tip = pick ? `${b.tip}: “${pick.example.question}”` : `${b.tip}. No recorded example is available yet`;
        return (
          <button key={b.id} type="button" className={`try ${b.id}`} aria-disabled={!pick} data-tip={tip}
            aria-label={`${b.label}. ${tip}`}
            onClick={() => { if (pick) void useStore.getState().play(pick); }}>
            {b.label}
          </button>
        );
      })}
    </div>
  );
}
