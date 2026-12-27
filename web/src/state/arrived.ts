import type { useStore } from './store';

type State = ReturnType<typeof useStore.getState>;

/** True once there is something to read: a refusal, a failure, or rows that have reached the casting floor. */
export function arrived(st: State): boolean {
  if (st.run?.error || st.run?.refusal) return true;
  if (!st.run?.result) return false;
  if (!st.pour) return st.run.phase === 'done';
  const cast = st.pour.steps.findIndex((x) => x.kind === 'cast');
  return st.stepIndex >= (cast >= 0 ? cast : st.pour.steps.length);
}
