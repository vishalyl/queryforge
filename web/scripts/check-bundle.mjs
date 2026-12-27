// After `npm run build`: what loads before the first frame, and that no development fixture got in.
import fs from 'node:fs';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';

const dist = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'dist');
const html = fs.readFileSync(path.join(dist, 'index.html'), 'utf8');
const assets = fs.readdirSync(path.join(dist, 'assets'));
const js = assets.filter((f) => f.endsWith('.js'));
const read = (f) => fs.readFileSync(path.join(dist, 'assets', f), 'utf8');

// First frame: the entry, what it preloads, and the lazily imported hall with its static imports.
const first = new Set();
const add = (file) => {
  if (first.has(file) || !js.includes(file)) return;
  first.add(file);
  for (const m of read(file).matchAll(/from\s*["']\.\/([^"']+\.js)["']|import\s*["']\.\/([^"']+\.js)["']/g)) add(m[1] ?? m[2]);
};
for (const m of html.matchAll(/assets\/([^"']+\.js)/g)) add(m[1]);
js.filter((f) => f.startsWith('Hall-')).forEach(add);
const gz = [...first].reduce((sum, f) => sum + gzipSync(read(f)).length, 0);

const marks = ['DEVELOPMENT FIXTURE', 'fixture-winners', 'development fixtures', '__store'];
const leaked = js.flatMap((f) => marks.filter((m) => read(f).includes(m)).map((m) => `${f}: ${m}`));

console.log(`JavaScript before the first frame: ${(gz / 1024).toFixed(1)} KB gzipped (budget 450) in ${[...first].join(', ')}`);
console.log(leaked.length ? `FIXTURES IN BUILD:\n${leaked.join('\n')}` : 'No development fixtures in the build.');
process.exit(leaked.length || gz > 450 * 1024 ? 1 : 0);
