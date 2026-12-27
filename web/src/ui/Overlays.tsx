// Small things that float over the hall: droplet rows, the table inspector, upload notes, server state.
import { useEffect, useState } from 'react';
import { api } from '../api/client';
import type { TableRows } from '../api/types';
import { formatCell } from '../charts/format';
import { announce } from '../state/pour';
import { useStore } from '../state/store';
import { CloseIcon, WarnIcon } from './icons';

export function DropletTip() {
  const droplet = useStore((s) => s.droplet);
  const run = useStore((s) => s.run);
  const schema = useStore((s) => s.schema);
  if (!droplet || !run?.trace || !schema) return null;
  const row = (table: string, rowid: number | null) => {
    if (rowid == null) return <p className="none">No matching row in {table}.</p>;
    const sample = run.trace!.samples[table]?.find((r) => r.rowid === rowid);
    const columns = schema.tables.find((t) => t.name === table)?.columns ?? [];
    return (
      <div>
        <h3>{table} <span>row {rowid}</span></h3>
        {sample ? (
          <dl>{columns.slice(0, 6).map((c, i) => <div key={c.name}><dt>{c.name}</dt><dd>{formatCell(sample.cells[i] ?? null)}</dd></div>)}</dl>
        ) : <p className="none">This row is outside the sample that was sent.</p>}
      </div>
    );
  };
  return (
    <aside className="droplet-tip" style={{ left: Math.min(droplet.x + 14, innerWidth - 300), top: Math.max(8, Math.min(droplet.y - 40, innerHeight - 320)) }}>
      {row(droplet.from, droplet.a)}
      {row(droplet.to, droplet.b)}
    </aside>
  );
}

export function Inspector() {
  const inspect = useStore((s) => s.inspect);
  const schema = useStore((s) => s.schema);
  const set = useStore((s) => s.set);
  const [data, setData] = useState<{ name: string; rows: TableRows | null } | null>(null);
  useEffect(() => {
    if (!inspect || !schema) return;
    let live = true;
    api().rows(schema.id, inspect).then((rows) => live && setData({ name: inspect, rows }), () => live && setData({ name: inspect, rows: null }));
    return () => { live = false; };
  }, [inspect, schema]);
  const table = schema?.tables.find((t) => t.name === inspect);
  if (!table || !schema) return null;
  const rows = data?.name === table.name ? data.rows : undefined;
  const keys = schema.edges.filter((e) => e.from_table === table.name || e.to_table === table.name);
  return (
    <aside className="plate inspector" aria-label={`Table ${table.name}`}>
      <header>
        <h2>{table.name}</h2>
        <span className="count">{table.rows.toLocaleString('en-US')} rows</span>
        <span className="grow" />
        <button type="button" className="icon-btn" aria-label="Close table" onClick={() => set({ inspect: null, pin: null })}><CloseIcon /></button>
      </header>
      <ul className="columns">
        {table.columns.map((c) => (
          <li key={c.name} className={c.pk ? 'pk' : c.fk ? 'fk' : ''} title={c.examples.length ? `for example ${c.examples.join(', ')}` : undefined}>
            {c.name}<span>{c.pk ? 'key' : c.fk ? 'link' : c.type.toLowerCase()}</span>
          </li>
        ))}
      </ul>
      {keys.length > 0 && (
        <p className="note">
          {keys.map((e) => `${e.from_table}.${e.from_columns.join(', ')} → ${e.to_table}.${e.to_columns.join(', ')}${e.inferred ? ' (guessed)' : ''}`).join(' · ')}
        </p>
      )}
      {rows === undefined ? <p className="note">Reading rows…</p> : rows === null ? <p className="note">The rows could not be read.</p> : (
        <div className="grid-wrap" tabIndex={0} aria-label="First rows">
          <table className="grid">
            <thead><tr>{rows.columns.map((c) => <th key={c}>{c}</th>)}</tr></thead>
            <tbody>{rows.rows.map((r, i) => <tr key={i}>{r.map((v, j) => <td key={j} className={v === null ? 'null' : ''}>{formatCell(v)}</td>)}</tr>)}</tbody>
          </table>
        </div>
      )}
      <p className="note">First {rows?.rows.length ?? 0} rows.</p>
    </aside>
  );
}

export function UploadNotes() {
  const upload = useStore((s) => s.upload);
  const schema = useStore((s) => s.schema);
  const databases = useStore((s) => s.databases);
  const dbId = useStore((s) => s.dbId);
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(id);
  }, []);
  if (databases.find((d) => d.id === dbId)?.source !== 'upload' || !schema) return null;
  const guessed = schema.edges.filter((e) => e.inferred).length;
  const minutes = upload.expiresAt ? Math.max(0, Math.round((upload.expiresAt - now) / 60000)) : null;
  return (
    <aside className="plate upload-notes">
      <p>Stays on this computer. {minutes != null ? `Deleted in ${minutes} minutes.` : 'Deleted after 60 minutes.'} <button type="button" className="quiet-btn" onClick={() => void useStore.getState().deleteUpload()}>Delete now</button></p>
      {guessed > 0 && <p>{guessed} {guessed === 1 ? 'connection was' : 'connections were'} guessed from column names (dashed).</p>}
      {upload.warnings.map((w) => <p key={w}>{w}</p>)}
      <p className="note">The model was trained on other databases and can be wrong here.</p>
    </aside>
  );
}

export function ServerLost() {
  const online = useStore((s) => s.online);
  useEffect(() => {
    if (online) return;
    const id = setInterval(() => void useStore.getState().init(), 3000);
    return () => clearInterval(id);
  }, [online]);
  if (online) return null;
  return (
    <div className="server-lost" role="alert">
      <WarnIcon />
      <p><strong>The local server is not responding.</strong> Start it with <code>start.bat</code>. Retrying…</p>
    </div>
  );
}

/** The schema and each stage of the pour, for screen readers. */
export function ScreenReader() {
  const schema = useStore((s) => s.schema);
  const pour = useStore((s) => s.pour);
  const stepIndex = useStore((s) => s.stepIndex);
  const step = pour && stepIndex >= 0 ? pour.steps[stepIndex] : null;
  return (
    <div className="sr-only">
      <p aria-live="polite">{step ? announce(step) : ''}</p>
      {schema && (
        <ul aria-label={`Schema of ${schema.title}`}>
          {schema.tables.map((t) => <li key={t.name}>{t.name}: {t.rows} rows, columns {t.columns.map((c) => c.name).join(', ')}</li>)}
          {schema.edges.map((e) => <li key={e.id}>{e.from_table} {e.from_columns.join(', ')} refers to {e.to_table} {e.to_columns.join(', ')}</li>)}
        </ul>
      )}
    </div>
  );
}
