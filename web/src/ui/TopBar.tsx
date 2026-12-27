import { isPhone, useStore, type QualitySetting } from '../state/store';

const size = (rows: number) => rows.toLocaleString('en-US', { notation: 'compact', maximumFractionDigits: 1 });

export function TopBar() {
  const view = useStore((s) => s.view);
  const databases = useStore((s) => s.databases);
  const dbId = useStore((s) => s.dbId);
  const quality = useStore((s) => s.quality);
  const low = useStore((s) => s.low);
  const reduced = useStore((s) => s.reducedMotion);
  const sound = useStore((s) => s.sound);
  const set = useStore((s) => s.set);
  const go = (v: typeof view) => set({ view: view === v ? 'foundry' : v, tour: null });

  return (
    <header className="topbar">
      <div className="brand">
        <button type="button" className="wordmark" onClick={() => set({ view: 'foundry' })}>QueryForge</button>
        {view === 'foundry' && databases.length > 0 && (
          <label className="picker">
            <span>Data</span>
            <select value={dbId ?? ''} onChange={(e) => void useStore.getState().selectDatabase(e.target.value)}>
              {databases.map((d) => (
                <option key={d.id} value={d.id}>{d.title} · {d.tables} {d.tables === 1 ? 'table' : 'tables'} · {size(d.rows)} rows{d.source === 'upload' ? ' (yours)' : ''}</option>
              ))}
            </select>
          </label>
        )}
      </div>
      <nav aria-label="Views and settings">
        <button type="button" data-tip="The same question answered by the AI before and after it studied" aria-pressed={view === 'replay'} onClick={() => go('replay')}>Before and after training</button>
        <button type="button" data-tip="The model, the data, the training and the results" aria-pressed={view === 'how'} onClick={() => go('how')}>How it works</button>
        <button type="button" data-tip="A few things to try, about half a minute" onClick={() => set({ view: 'foundry', tour: 0 })}>Show me around</button>
        <label className="setting" data-tip="Lower the graphics if the movement stutters">
          <span>Graphics</span>
          <select value={quality} onChange={(e) => useStore.getState().setQuality(e.target.value as QualitySetting)}>
            <option value="auto">Auto{quality === 'auto' && low && !isPhone() ? ' (low)' : ''}</option>
            <option value="high">High</option>
            <option value="low">Low</option>
          </select>
        </label>
        <button type="button" data-tip="Show results without the flowing animation" aria-pressed={reduced} onClick={() => useStore.getState().setReducedMotion(!reduced)}>Less motion</button>
        <button type="button" data-tip="Quiet furnace sounds. Off until you turn them on" aria-pressed={sound} onClick={() => set({ sound: !sound })}>
          {sound ? 'Sound on' : 'Sound off'}
        </button>
      </nav>
    </header>
  );
}
