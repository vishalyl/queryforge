// Builds DEVELOPMENT FIXTURES by running hand-written SQL on the real BIRD dev database formula_1.
// Every row, count and plan step below is read from the database; no model is involved.
// Used by tests and by `vite dev` with ?fixtures. Never part of the production build.
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const out = path.resolve(here, '../src/fixtures');
const dbFile = path.resolve(here, '../../data/dev/dev_databases/formula_1/formula_1.sqlite');
const db = new DatabaseSync(dbFile, { readOnly: true });
const LABEL = 'DEVELOPMENT FIXTURE: SQL written by hand, every value read from BIRD formula_1. Not model output.';
const all = (sql) => db.prepare(sql).all();
const one = (sql) => db.prepare(sql).get();
const q = (name) => `"${name.replaceAll('"', '""')}"`;
const write = (file, data) => fs.writeFileSync(path.join(out, file), JSON.stringify(data) + '\n');
const cell = (v) => (v === null || v === undefined ? null : typeof v === 'bigint' ? Number(v) : v instanceof Uint8Array ? `<blob ${v.length} bytes>` : v);

const tableNames = all("select name from sqlite_master where type='table' and name not like 'sqlite_%'").map((r) => r.name);
const info = Object.fromEntries(tableNames.map((t) => [t, all(`pragma table_info(${q(t)})`)]));
const rowsOf = Object.fromEntries(tableNames.map((t) => [t, one(`select count(*) n from ${q(t)}`).n]));
const edges = tableNames.flatMap((t) =>
  all(`pragma foreign_key_list(${q(t)})`).map((f) => ({
    id: `${t}.${f.from}>${f.table}.${f.to}`, from_table: t, from_columns: [f.from], to_table: f.table, to_columns: [f.to], inferred: false,
  })));
const tables = tableNames.map((t) => ({
  name: t,
  rows: rowsOf[t],
  columns: info[t].map((c) => ({
    name: c.name, type: c.type, pk: c.pk > 0, fk: edges.some((e) => e.from_table === t && e.from_columns.includes(c.name)),
    examples: all(`select distinct ${q(c.name)} v from ${q(t)} where ${q(c.name)} is not null limit 3`).map((r) => String(cell(r.v))),
  })),
}));
const bytes = fs.statSync(dbFile).size;
write('databases.json', { _label: LABEL, databases: [{ id: 'formula_1', title: 'Formula 1', source: 'bird-dev', tables: tables.length, rows: Object.values(rowsOf).reduce((a, b) => a + b, 0), bytes, expires_at: null }] });
write('schema_formula_1.json', { _label: LABEL, id: 'formula_1', title: 'Formula 1', tables, edges });
write('rows_formula_1.json', Object.fromEntries(tableNames.map((t) => {
  const rows = all(`select * from ${q(t)} limit 20`);
  return [t, { columns: info[t].map((c) => c.name), rows: rows.map((r) => info[t].map((c) => cell(r[c.name]))) }];
})));

// ---------- streams ----------
const edge = (a, b) => edges.find((e) => `${e.from_table}.${e.from_columns[0]}` === a && `${e.to_table}.${e.to_columns[0]}` === b)?.id ?? null;

function clausesOf(sql, list) {
  let cursor = 0;
  return list.map((c, i) => {
    const start = sql.indexOf(c.text, c.anywhere ? 0 : cursor);
    if (start < 0) throw new Error(`clause text not found: ${c.text}`);
    if (!c.anywhere) cursor = start + c.text.length;
    return { id: `c${i}`, kind: c.kind, start, end: start + c.text.length, scope: 0, tables: c.tables ?? [], columns: c.columns ?? [], edge_ids: c.edge_ids ?? [] };
  });
}

function planOf(sql, aliases) {
  return all(`explain query plan ${sql}`).map((s) => {
    const m = /^(SCAN|SEARCH) (\w+)/.exec(s.detail);
    const table = m ? aliases[m[2]] ?? (tableNames.includes(m[2]) ? m[2] : null) : null;
    const index = /USING (?:COVERING )?(?:INDEX (\w+)|(?:INTEGER )?PRIMARY KEY)/.exec(s.detail);
    return { id: s.id, parent: s.parent, detail: s.detail, table, access: m ? (m[1] === 'SCAN' ? 'scan' : 'search') : 'other', index: index ? index[1] ?? 'primary key' : null };
  });
}

function resultOf(sql) {
  const st = db.prepare(sql);
  const names = st.columns().map((c) => c.name);
  st.setReturnArrays(true);
  const t0 = performance.now();
  const rows = st.all();
  const elapsed = Math.round((performance.now() - t0) * 10) / 10;
  const columns = names.map((name, i) => {
    const vals = rows.map((r) => r[i]).filter((v) => v !== null);
    const type = !vals.length ? 'null' : vals.every((v) => typeof v === 'number') ? (/year/i.test(name) ? 'date' : 'number') : vals.every((v) => /^\d{4}-\d{2}-\d{2}/.test(String(v))) ? 'date' : 'text';
    return { name, type };
  });
  return { columns, rows: rows.slice(0, 500).map((r) => r.map(cell)), row_count: Math.min(rows.length, 500), truncated: rows.length > 500, elapsed_ms: elapsed };
}

/** spec.trace: {from:{table,alias}, joins:[{table,alias,on,left,edge,with}], where, group:{by,label}, having, limit} */
function traceOf(spec, clauses) {
  const t = spec.trace;
  const idOf = (kind, nth = 0) => clauses.filter((c) => c.kind === kind)[nth].id;
  const stages = [];
  const joins = [];
  const used = {};
  const note = (table, rowid) => {
    if (rowid === null) return;
    (used[table] ??= new Set());
    if (used[table].size < 40) used[table].add(rowid);
  };
  let from = `${q(t.from.table)} ${t.from.alias}`;
  const count = (sql) => one(`select count(*) n from ${sql}`).n;
  let n = count(from);
  stages.push({ clause_id: idOf('from'), kind: 'from', rows_in: n, rows_out: n, exact: true });
  t.joins?.forEach((j, i) => {
    const next = `${from} ${j.left ? 'left join' : 'join'} ${q(j.table)} ${j.alias} on ${j.on}`;
    const m = count(next);
    stages.push({ clause_id: idOf('join', i), kind: 'join', rows_in: n, rows_out: m, exact: true });
    const other = [t.from, ...t.joins].find((s) => s.alias === j.with);
    const pairs = all(`select ${j.with}.rowid a, ${j.alias}.rowid b from ${next} limit 200`).map((r) => [r.a, r.b]);
    for (const [a, b] of pairs) { note(other.table, a); note(j.table, b); }
    joins.push({ clause_id: idOf('join', i), edge_id: j.edge, from_table: other.table, to_table: j.table, pairs });
    from = next; n = m;
  });
  let tail = from;
  if (t.where) {
    tail = `${from} where ${t.where}`;
    const m = count(tail);
    stages.push({ clause_id: idOf('where'), kind: 'where', rows_in: n, rows_out: m, exact: true });
    n = m;
  }
  let groups = null;
  if (t.group) {
    const g = `${tail} group by ${t.group.by}`;
    const total = count(`(select 1 from ${g})`);
    const top = all(`select ${t.group.label} l, count(*) n from ${g} order by n desc limit 24`);
    groups = { count: total, sizes: top.map((r) => r.n), labels: top.map((r) => String(r.l)) };
    stages.push({ clause_id: idOf('group'), kind: 'group', rows_in: n, rows_out: total, exact: true });
    n = total;
    if (t.having) {
      const m = count(`(select 1 from ${g} having ${t.having})`);
      stages.push({ clause_id: idOf('having'), kind: 'having', rows_in: n, rows_out: m, exact: true });
      n = m;
    }
  }
  if (t.limit) stages.push({ clause_id: idOf('limit'), kind: 'limit', rows_in: n, rows_out: Math.min(n, t.limit), exact: true });
  const samples = Object.fromEntries(Object.entries(used).map(([table, ids]) => [table, [...ids].map((id) => {
    const r = one(`select * from ${q(table)} where rowid=${id}`);
    return { rowid: id, cells: info[table].map((c) => cell(r[c.name])) };
  })]));
  return { available: true, scope: 0, complete: true, stages, joins, groups, samples };
}

function chartOf(r) {
  const num = r.columns.map((c, i) => [c, i]).filter(([c]) => c.type === 'number').map(([c]) => c.name);
  const date = r.columns.find((c) => c.type === 'date' || /year/i.test(c.name));
  const text = r.columns.filter((c) => c.type === 'text');
  const base = { sort: 'as_returned' };
  if (r.row_count === 1 && num.length >= 1 && r.columns.length <= 2) return { ...base, type: 'number', x: null, y: num, reason: 'one row of numbers' };
  if (date && r.columns.length >= 2 && num.filter((n) => n !== date.name).length) return { ...base, type: 'line', x: date.name, y: num.filter((n) => n !== date.name), reason: 'a year and numbers' };
  if (text.length === 1 && num.length && r.row_count >= 2 && r.row_count <= 30) return { ...base, type: 'bar', x: text[0].name, y: num, reason: 'one text column and numbers' };
  if (num.length === 2 && r.columns.length === 2 && r.row_count > 10) return { ...base, type: 'scatter', x: num[0], y: [num[1]], reason: 'two numbers' };
  return { ...base, type: 'table', x: null, y: [], reason: 'no chart fits' };
}

let seq = 0;
const ev = (type, t_ms, data) => ({ type, data: { seq: seq++, t_ms, ...data } });
const tokensOf = (sql) => sql.match(/\s*\S+/g) ?? [];

function stream(name, spec) {
  seq = 0;
  const events = [
    ev('start', 1, { request_id: `fixture-${name}`, saved: true, run_id: null, model_stage: 'base' }),
    ev('status', 2, { phase: 'generating', queue_position: 0 }),
  ];
  let t = 120;
  const text = spec.sql ?? spec.streamed ?? '';
  for (const tok of tokensOf(text)) events.push(ev('token', (t += 35), { text: tok }));
  if (spec.refusal) {
    events.push(ev('refusal', t + 40, spec.refusal), ev('done', t + 45, { timings_ms: { load: 0, generate: t, execute: 0, trace: 0, total: t + 45 }, tokens: tokensOf(text).length }));
  } else {
    const clauses = clausesOf(spec.sql, spec.clauses);
    events.push(ev('sql_final', t + 20, { sql: spec.sql, clauses }));
    if (spec.error) {
      events.push(ev('error', t + 40, { ...spec.error, stage: spec.stage, sql: spec.sql }));
    } else {
      const result = resultOf(spec.sql);
      events.push(
        ev('plan', t + 30, { steps: planOf(spec.sql, spec.aliases ?? {}) }),
        ev('result', t + 60, result),
        ev('trace', t + 90, spec.noTrace ? { available: false, reason: spec.noTrace } : traceOf(spec, clauses)),
        ev('chart', t + 95, chartOf(result)),
        ev('done', t + 100, { timings_ms: { load: 0, generate: t, execute: result.elapsed_ms, trace: 30, total: t + 100 }, tokens: tokensOf(text).length }),
      );
    }
  }
  write(`stream_${name}.json`, { _label: LABEL, database_id: 'formula_1', name, kind: spec.kind ?? 'answer', question: spec.question, events });
  console.log(name, events.length, 'events');
}

const jRaces = (alias, w, child) => ({ table: 'races', alias, on: `${w}.raceId = ${alias}.raceId`, with: w, edge: edge(`${child}.raceId`, 'races.raceId') });

stream('winners', {
  question: 'Which five constructors have won the most races since 2000?',
  sql: "SELECT c.name, COUNT(*) AS wins\nFROM results AS r\nJOIN races AS ra ON r.raceId = ra.raceId\nJOIN constructors AS c ON r.constructorId = c.constructorId\nWHERE r.positionOrder = 1 AND ra.year >= 2000\nGROUP BY c.name\nORDER BY wins DESC\nLIMIT 5",
  aliases: { r: 'results', ra: 'races', c: 'constructors' },
  clauses: [
    { kind: 'select', text: 'SELECT c.name, COUNT(*) AS wins', tables: ['constructors'], columns: ['constructors.name'] },
    { kind: 'from', text: 'FROM results AS r', tables: ['results'] },
    { kind: 'join', text: 'JOIN races AS ra ON r.raceId = ra.raceId', tables: ['results', 'races'], columns: ['results.raceId', 'races.raceId'], edge_ids: [edge('results.raceId', 'races.raceId')] },
    { kind: 'join', text: 'JOIN constructors AS c ON r.constructorId = c.constructorId', tables: ['results', 'constructors'], columns: ['results.constructorId', 'constructors.constructorId'], edge_ids: [edge('results.constructorId', 'constructors.constructorId')] },
    { kind: 'where', text: 'WHERE r.positionOrder = 1 AND ra.year >= 2000', tables: ['results', 'races'], columns: ['results.positionOrder', 'races.year'] },
    { kind: 'group', text: 'GROUP BY c.name', tables: ['constructors'], columns: ['constructors.name'] },
    { kind: 'order', text: 'ORDER BY wins DESC' },
    { kind: 'limit', text: 'LIMIT 5' },
  ],
  trace: {
    from: { table: 'results', alias: 'r' },
    joins: [jRaces('ra', 'r', 'results'), { table: 'constructors', alias: 'c', on: 'r.constructorId = c.constructorId', with: 'r', edge: edge('results.constructorId', 'constructors.constructorId') }],
    where: 'r.positionOrder = 1 AND ra.year >= 2000', group: { by: 'c.name', label: 'c.name' }, limit: 5,
  },
});

stream('count', {
  question: 'How many pit stops took place in 2012?',
  sql: 'SELECT COUNT(*) AS pit_stops\nFROM pitStops AS p\nJOIN races AS ra ON p.raceId = ra.raceId\nWHERE ra.year = 2012',
  aliases: { p: 'pitStops', ra: 'races' },
  clauses: [
    { kind: 'select', text: 'SELECT COUNT(*) AS pit_stops' },
    { kind: 'from', text: 'FROM pitStops AS p', tables: ['pitStops'] },
    { kind: 'join', text: 'JOIN races AS ra ON p.raceId = ra.raceId', tables: ['pitStops', 'races'], columns: ['pitStops.raceId', 'races.raceId'], edge_ids: [edge('pitStops.raceId', 'races.raceId')] },
    { kind: 'where', text: 'WHERE ra.year = 2012', tables: ['races'], columns: ['races.year'] },
  ],
  trace: { from: { table: 'pitStops', alias: 'p' }, joins: [{ table: 'races', alias: 'ra', on: 'p.raceId = ra.raceId', with: 'p', edge: edge('pitStops.raceId', 'races.raceId') }], where: 'ra.year = 2012' },
});

stream('per_year', {
  question: 'How many races were held in each season?',
  sql: 'SELECT year, COUNT(*) AS races\nFROM races\nGROUP BY year\nORDER BY year',
  clauses: [
    { kind: 'select', text: 'SELECT year, COUNT(*) AS races', tables: ['races'], columns: ['races.year'] },
    { kind: 'from', text: 'FROM races', tables: ['races'] },
    { kind: 'group', text: 'GROUP BY year', tables: ['races'], columns: ['races.year'] },
    { kind: 'order', text: 'ORDER BY year' },
  ],
  trace: { from: { table: 'races', alias: 'races' }, group: { by: 'year', label: 'year' } },
});

stream('grid_finish', {
  question: 'Compare grid position with finishing order for the 2009 season.',
  sql: 'SELECT r.grid, r.positionOrder\nFROM results AS r\nJOIN races AS ra ON r.raceId = ra.raceId\nWHERE ra.year = 2009 AND r.grid > 0',
  aliases: { r: 'results', ra: 'races' },
  clauses: [
    { kind: 'select', text: 'SELECT r.grid, r.positionOrder', tables: ['results'], columns: ['results.grid', 'results.positionOrder'] },
    { kind: 'from', text: 'FROM results AS r', tables: ['results'] },
    { kind: 'join', text: 'JOIN races AS ra ON r.raceId = ra.raceId', tables: ['results', 'races'], edge_ids: [edge('results.raceId', 'races.raceId')] },
    { kind: 'where', text: 'WHERE ra.year = 2009 AND r.grid > 0', tables: ['races', 'results'], columns: ['races.year', 'results.grid'] },
  ],
  trace: { from: { table: 'results', alias: 'r' }, joins: [jRaces('ra', 'r', 'results')], where: 'ra.year = 2009 AND r.grid > 0' },
});

stream('many_rows', {
  question: 'List every driver with their nationality and date of birth.',
  sql: 'SELECT forename, surname, nationality, dob\nFROM drivers\nORDER BY surname',
  clauses: [
    { kind: 'select', text: 'SELECT forename, surname, nationality, dob', tables: ['drivers'], columns: ['drivers.forename', 'drivers.surname', 'drivers.nationality', 'drivers.dob'] },
    { kind: 'from', text: 'FROM drivers', tables: ['drivers'] },
    { kind: 'order', text: 'ORDER BY surname', tables: ['drivers'], columns: ['drivers.surname'] },
  ],
  trace: { from: { table: 'drivers', alias: 'drivers' } },
});

stream('having', {
  question: 'Which drivers have started more than 250 races?',
  sql: 'SELECT d.surname, COUNT(*) AS starts\nFROM drivers AS d\nJOIN results AS r ON r.driverId = d.driverId\nGROUP BY d.driverId\nHAVING COUNT(*) > 250\nORDER BY starts DESC',
  aliases: { d: 'drivers', r: 'results' },
  clauses: [
    { kind: 'select', text: 'SELECT d.surname, COUNT(*) AS starts', tables: ['drivers'], columns: ['drivers.surname'] },
    { kind: 'from', text: 'FROM drivers AS d', tables: ['drivers'] },
    { kind: 'join', text: 'JOIN results AS r ON r.driverId = d.driverId', tables: ['drivers', 'results'], edge_ids: [edge('results.driverId', 'drivers.driverId')] },
    { kind: 'group', text: 'GROUP BY d.driverId', tables: ['drivers'], columns: ['drivers.driverId'] },
    { kind: 'having', text: 'HAVING COUNT(*) > 250' },
    { kind: 'order', text: 'ORDER BY starts DESC' },
  ],
  trace: {
    from: { table: 'drivers', alias: 'd' }, joins: [{ table: 'results', alias: 'r', on: 'r.driverId = d.driverId', with: 'd', edge: edge('results.driverId', 'drivers.driverId') }],
    group: { by: 'd.driverId', label: 'd.surname' }, having: 'count(*) > 250',
  },
});

stream('left_join', {
  question: 'How many races has each circuit hosted, including circuits with none?',
  sql: 'SELECT c.name, COUNT(ra.raceId) AS races\nFROM circuits AS c\nLEFT JOIN races AS ra ON ra.circuitId = c.circuitId\nGROUP BY c.circuitId\nORDER BY races DESC\nLIMIT 10',
  aliases: { c: 'circuits', ra: 'races' },
  clauses: [
    { kind: 'select', text: 'SELECT c.name, COUNT(ra.raceId) AS races', tables: ['circuits'], columns: ['circuits.name', 'races.raceId'] },
    { kind: 'from', text: 'FROM circuits AS c', tables: ['circuits'] },
    { kind: 'join', text: 'LEFT JOIN races AS ra ON ra.circuitId = c.circuitId', tables: ['circuits', 'races'], edge_ids: [edge('races.circuitId', 'circuits.circuitId')] },
    { kind: 'group', text: 'GROUP BY c.circuitId', tables: ['circuits'], columns: ['circuits.circuitId'] },
    { kind: 'order', text: 'ORDER BY races DESC' },
    { kind: 'limit', text: 'LIMIT 10' },
  ],
  trace: {
    from: { table: 'circuits', alias: 'c' }, joins: [{ table: 'races', alias: 'ra', on: 'ra.circuitId = c.circuitId', left: true, with: 'c', edge: edge('races.circuitId', 'circuits.circuitId') }],
    group: { by: 'c.circuitId', label: 'c.name' }, limit: 10,
  },
});

stream('zero', {
  question: 'Which races were held in 1920?',
  sql: 'SELECT name\nFROM races\nWHERE year = 1920',
  clauses: [
    { kind: 'select', text: 'SELECT name', tables: ['races'], columns: ['races.name'] },
    { kind: 'from', text: 'FROM races', tables: ['races'] },
    { kind: 'where', text: 'WHERE year = 1920', tables: ['races'], columns: ['races.year'] },
  ],
  trace: { from: { table: 'races', alias: 'races' }, where: 'year = 1920' },
});

stream('unmeasured', {
  question: 'What is the fastest lap time recorded?',
  sql: 'SELECT MIN(milliseconds) AS fastest_ms\nFROM lapTimes',
  noTrace: 'the row-count budget of 3 seconds ran out',
  clauses: [
    { kind: 'select', text: 'SELECT MIN(milliseconds) AS fastest_ms', tables: ['lapTimes'], columns: ['lapTimes.milliseconds'] },
    { kind: 'from', text: 'FROM lapTimes', tables: ['lapTimes'] },
  ],
});

stream('refusal', {
  kind: 'refusal',
  question: 'What salary did each driver earn in 2010?',
  refusal: { message: "This database can't answer that.", missing: 'driver salaries' },
});

stream('sql_error', {
  kind: 'model_wrong',
  question: 'Which team has the most engine failures?',
  sql: 'SELECT team, COUNT(*)\nFROM results\nGROUP BY team',
  stage: 'executing',
  error: { code: 'sql_error', message: 'no such column: team', hint: 'results has constructorId; names are in constructors' },
  clauses: [
    { kind: 'select', text: 'SELECT team, COUNT(*)' },
    { kind: 'from', text: 'FROM results', tables: ['results'] },
    { kind: 'group', text: 'GROUP BY team' },
  ],
});

stream('timeout', {
  question: 'Pair every lap with every other lap.',
  sql: 'SELECT COUNT(*)\nFROM lapTimes AS a, lapTimes AS b',
  stage: 'executing',
  error: { code: 'timeout', message: 'The query was stopped after 5 seconds.', hint: null },
  clauses: [
    { kind: 'select', text: 'SELECT COUNT(*)' },
    { kind: 'from', text: 'FROM lapTimes AS a, lapTimes AS b', tables: ['lapTimes'] },
  ],
});
