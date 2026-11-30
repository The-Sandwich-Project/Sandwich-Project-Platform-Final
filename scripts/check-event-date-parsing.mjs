#!/usr/bin/env node
/**
 * Event date parsing gate: date-only event fields must not go through
 * `new Date(...)` or `parseISO(...)` in client code.
 *
 * scheduledEventDate / desiredEventDate are calendar days stored as
 * `timestamp`, so the API sends UTC midnight ("2026-12-02T00:00:00.000Z").
 * `new Date()` on that is 7pm the day before in Eastern, which is the
 * recurring "event shows a day early" bug. Use the helpers in
 * client/src/lib/date-utils.ts instead:
 *   - parseEventDate(value)        → Date at local noon on the right day
 *   - eventDateKey(value)          → 'YYYY-MM-DD' for grouping / matching
 *   - formatDateForDisplay(value)  → "Wednesday, December 2, 2026"
 *   - formatDateShort(value)       → "Wed, Dec 2"
 *   - formatEventDay(value, opts)  → drop-in for new Date(value).toLocaleDateString(opts)
 *
 * Flags, in client/src (tests and date-utils.ts skipped, comment lines ignored):
 *   new Date(<anything>EventDate ...)   parseISO(<anything>EventDate ...)
 *
 * Existing offenders are baselined per file in
 * scripts/event-date-parsing-baseline.json. A PR fails if a file gets MORE
 * than its baselined count. The baseline may only shrink: after fixing some,
 * run with --update.
 *
 * Usage:
 *   node scripts/check-event-date-parsing.mjs            # check
 *   node scripts/check-event-date-parsing.mjs --update   # rewrite the baseline
 */
import { readFileSync, readdirSync, statSync, writeFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.join(ROOT, 'client', 'src');
const BASELINE = path.join(ROOT, 'scripts', 'event-date-parsing-baseline.json');
const EXTENSIONS = new Set(['.ts', '.tsx']);
const SKIP = [/client\/src\/lib\/date-utils\.ts$/];

// new Date( / parseISO( whose argument (up to the first paren) names a *EventDate field.
const PATTERN = /\b(?:new\s+Date|parseISO)\(\s*[^()]*?\b\w*EventDate\b/g;

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) {
      if (name === 'node_modules' || name === '__tests__') continue;
      walk(full, out);
    } else if (EXTENSIONS.has(path.extname(name)) && !/\.test\.tsx?$/.test(name)) {
      out.push(full);
    }
  }
  return out;
}

const counts = new Map();
const hits = new Map();
for (const file of walk(SRC)) {
  const rel = path.relative(ROOT, file).split(path.sep).join('/');
  if (SKIP.some((re) => re.test(rel))) continue;
  readFileSync(file, 'utf8')
    .split('\n')
    .forEach((line, i) => {
      const trimmed = line.trim();
      if (trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*')) return;
      for (const m of line.matchAll(PATTERN)) {
        counts.set(rel, (counts.get(rel) || 0) + 1);
        if (!hits.has(rel)) hits.set(rel, []);
        hits.get(rel).push(`${rel}:${i + 1}  ${m[0].trim()}`);
      }
    });
}

if (process.argv.includes('--update')) {
  const sorted = Object.fromEntries([...counts.entries()].sort(([a], [b]) => a.localeCompare(b)));
  writeFileSync(BASELINE, JSON.stringify(sorted, null, 2) + '\n');
  const total = [...counts.values()].reduce((a, b) => a + b, 0);
  console.log(`Wrote baseline: ${counts.size} file(s), ${total} occurrence(s).`);
  process.exit(0);
}

const baseline = existsSync(BASELINE) ? JSON.parse(readFileSync(BASELINE, 'utf8')) : {};
const introduced = [];
for (const [file, count] of counts) {
  const base = baseline[file] || 0;
  if (count > base) introduced.push({ file, count, base });
}

if (introduced.length) {
  console.error('Date-only event fields parsed with new Date()/parseISO() (shows the day before in Eastern):\n');
  for (const { file, count, base } of introduced) {
    console.error(`  ${file}  (baselined ${base}, now ${count})`);
    for (const h of hits.get(file)) console.error(`    ${h}`);
  }
  console.error(
    '\nUse parseEventDate / eventDateKey / formatDateForDisplay / formatDateShort from ' +
      'client/src/lib/date-utils.ts instead.'
  );
  process.exit(1);
}

const shrunk = Object.keys(baseline).filter((f) => (counts.get(f) || 0) < baseline[f]);
if (shrunk.length) {
  console.log(`${shrunk.length} baselined file(s) improved: run with --update to shrink the baseline.`);
}
console.log('Event date parsing check passed.');
