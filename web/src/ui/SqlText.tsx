import type { Clause } from '../api/types';

const TOKEN = /('(?:[^']|'')*'|"(?:[^"]|"")*"|`[^`]*`|\b\d+(?:\.\d+)?\b|\b(?:select|from|where|join|left|right|inner|outer|cross|on|and|or|not|in|is|null|like|between|group|by|having|order|asc|desc|limit|offset|as|distinct|union|all|intersect|except|with|case|when|then|else|end|exists|count|sum|avg|min|max|cast|iif|strftime|substr)\b)/gi;

export function highlight(text: string) {
  return text.split(TOKEN).map((part, i) => {
    if (!part) return null;
    if (i % 2 === 0) return part;
    const cls = part.startsWith("'") ? 'str' : /^\d/.test(part) ? 'num' : part.startsWith('"') || part.startsWith('`') ? '' : 'kw';
    return cls ? <span key={i} className={cls}>{part}</span> : part;
  });
}

/** Cut the SQL at every clause edge; each piece belongs to the smallest clause that holds it. */
export function segments(sql: string, clauses: Clause[]) {
  const cuts = [...new Set([0, sql.length, ...clauses.flatMap((c) => [c.start, c.end])])].filter((x) => x >= 0 && x <= sql.length).sort((a, b) => a - b);
  return cuts.slice(1).map((end, i) => {
    const start = cuts[i];
    const inside = clauses.filter((c) => c.start <= start && c.end >= end).sort((a, b) => a.end - a.start - (b.end - b.start));
    return { text: sql.slice(start, end), clause: inside[0] ?? null };
  });
}
