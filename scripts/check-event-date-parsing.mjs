#!/usr/bin/env node
/**
 * Event date parsing gate: date-only event fields must not go through
 * `new Date(...)`, `parseISO(...)` or `parseDateOnly(...)` in client code.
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
 *   - eventDayStart(value)         → Date at local midnight on the right day
 *   - eventDateTime(value)         → sortable number
 *
 * Flags, in client/src (tests and date-utils.ts skipped, comment lines ignored):
 *   1. new Date(<anything>EventDate ...)   parseISO(<anything>EventDate ...)
 *      including calls split across lines.
 *   2. A variable holding an event date, used the same way:
 *        const d = getEffectiveEventDate(e);   // or = x.scheduledEventDate
 *        new Date(d)   parseISO(d)   parseDateOnly(d)   d + 'T00:00:00'
 *      (gluing a time on is Invalid Date for the API's full timestamps).
 *      Tracked by name across the file, so reusing that name for a
 *      different value is flagged too: rename it or use a helper.
 *   3. parseDateOnly(...) at all, except parseDateOnly(getTodayString()).
 *      It's for plain YYYY-MM-DD strings; the client gets event dates as
 *      timestamps, which it turns into the evening before. Use parseEventDate,
 *      which handles both.
 *
 * Existing offenders are baselined per file in
 * scripts/event-date-parsing-baseline.json. A PR fails if a file gets MORE
 * than its baselined count. The baseline may only shrink:
 *   - --update only lowers or removes entries; it refuses if any file grew
 *   - CI also runs --no-growth <base branch's baseline>, which fails if the
 *     committed baseline has a file or count the base branch's doesn't
 *     (catches hand edits)
 *
 * Usage:
 *   node scripts/check-event-date-parsing.mjs                       # check (CI)
 *   node scripts/check-event-date-parsing.mjs --update              # shrink the baseline
 *   node scripts/check-event-date-parsing.mjs --no-growth old.json  # CI: baseline didn't grow
 */
import { readFileSync, readdirSync, statSync, writeFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// EVENT_DATE_ROOT and EVENT_DATE_BASELINE point the check at a fixture project
// (tests only).
const ROOT =
  process.env.EVENT_DATE_ROOT || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.join(ROOT, 'client', 'src');
const BASELINE =
  process.env.EVENT_DATE_BASELINE || path.join(ROOT, 'scripts', 'event-date-parsing-baseline.json');
const EXTENSIONS = new Set(['.ts', '.tsx']);
const SKIP = [/client\/src\/lib\/date-utils\.ts$/];

// new Date( / parseISO( whose argument (up to the first paren, across lines)
// names a *EventDate field.
const PATTERN = /\b(?:new\s+Date|parseISO)\(\s*[^()]*?\b\w*EventDate\b/g;

// Rule 2: `const|let|var NAME = getEffectiveEventDate(` or `= <x>.scheduledEventDate`.
const EVENT_DATE_ASSIGNMENT =
  /\b(?:const|let|var)\s+(\w+)\s*(?::[^=;]+)?=\s*(?:getEffectiveEventDate\(|[\w.?!]*\b(?:scheduled|desired)EventDate\b)/g;
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const usedAsDate = (name) =>
  new RegExp(
    `\\b(?:new\\s+Date|parseISO|parseDateOnly)\\(\\s*${escapeRe(name)}\\b|\\b${escapeRe(name)}\\s*\\+\\s*['"\`]T\\d`,
    'g'
  );
// Rule 3: any parseDateOnly( other than parseDateOnly(getTodayString()).
const PARSE_DATE_ONLY = /\bparseDateOnly\(\s*(?!getTodayString\(\)\s*\))/g;

/** Every match in a file's text as { line, text }, skipping comment lines. */
export function findEventDateParsing(source) {
  const lineStarts = [0];
  for (let i = 0; i < source.length; i++) if (source[i] === '\n') lineStarts.push(i + 1);
  const lineOf = (index) => {
    let lo = 0;
    let hi = lineStarts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (lineStarts[mid] <= index) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  };
  const isComment = (line) => {
    const lineText = source.slice(lineStarts[line], lineStarts[line + 1] ?? source.length).trim();
    return lineText.startsWith('//') || lineText.startsWith('*') || lineText.startsWith('/*');
  };
  const patterns = [PATTERN, PARSE_DATE_ONLY];
  const names = new Set([...source.matchAll(EVENT_DATE_ASSIGNMENT)].map((m) => m[1]));
  for (const name of names) patterns.push(usedAsDate(name));

  const seen = new Set();
  const out = [];
  for (const re of patterns) {
    for (const m of source.matchAll(re)) {
      if (seen.has(m.index)) continue; // one report per call, whichever rule hit
      seen.add(m.index);
      const line = lineOf(m.index);
      if (isComment(line)) continue;
      out.push({ line: line + 1, text: m[0].replace(/\s+/g, ' ').trim() });
    }
  }
  return out.sort((a, b) => a.line - b.line);
}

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

function main() {
const loadJson = (file) => (existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null);
const baseline = loadJson(BASELINE) || {};

// CI: the committed baseline may not hold a file, or a higher count, than the
// base branch's. Catches hand edits and `--update` runs that grew it.
const growthIdx = process.argv.indexOf('--no-growth');
if (growthIdx >= 0) {
  const basePath = process.argv[growthIdx + 1];
  const base = basePath ? loadJson(basePath) : null;
  if (!base) {
    console.log('No base-branch baseline to compare against; skipping growth check.');
    return;
  }
  const grown = Object.entries(baseline).filter(([file, count]) => count > (base[file] || 0));
  if (grown.length) {
    console.error('The event-date baseline grew compared with the base branch:\n');
    for (const [file, count] of grown) console.error(`  ${file}  (base ${base[file] || 0}, now ${count})`);
    console.error('\nThe baseline may only shrink: fix these instead of baselining them.');
    process.exit(1);
  }
  console.log('Event-date baseline did not grow.');
  return;
}

const counts = new Map();
const hits = new Map();
for (const file of walk(SRC)) {
  const rel = path.relative(ROOT, file).split(path.sep).join('/');
  if (SKIP.some((re) => re.test(rel))) continue;
  for (const { line, text } of findEventDateParsing(readFileSync(file, 'utf8'))) {
    counts.set(rel, (counts.get(rel) || 0) + 1);
    if (!hits.has(rel)) hits.set(rel, []);
    hits.get(rel).push(`${rel}:${line}  ${text}`);
  }
}

if (process.argv.includes('--update')) {
  const grew = [...counts].filter(([file, count]) => count > (baseline[file] || 0));
  if (grew.length) {
    console.error('Refusing to update: these files have MORE unsafe calls than the baseline allows.');
    console.error('--update only shrinks the baseline. Fix them instead:\n');
    for (const [file] of grew) for (const h of hits.get(file)) console.error(`  ${h}`);
    process.exit(1);
  }
  const kept = Object.fromEntries(
    [...counts.entries()].filter(([, n]) => n > 0).sort(([a], [b]) => a.localeCompare(b))
  );
  writeFileSync(BASELINE, JSON.stringify(kept, null, 2) + '\n');
  const total = [...counts.values()].reduce((a, b) => a + b, 0);
  console.log(`Baseline shrunk: ${counts.size} file(s), ${total} occurrence(s).`);
  return;
}

const introduced = [];
for (const [file, count] of counts) {
  const base = baseline[file] || 0;
  if (count > base) introduced.push({ file, count, base });
}

if (introduced.length) {
  console.error(
    'Date-only event fields parsed with new Date()/parseISO()/parseDateOnly() or a glued-on time ' +
      '(shows the day before in Eastern, or Invalid Date):\n'
  );
  for (const { file, count, base } of introduced) {
    console.error(`  ${file}  (baselined ${base}, now ${count})`);
    for (const h of hits.get(file)) console.error(`    ${h}`);
  }
  console.error(
    '\nUse parseEventDate / eventDayStart / eventDateKey / eventDateTime / formatEventDay / formatDateForDisplay / formatDateShort from ' +
      'client/src/lib/date-utils.ts instead.'
  );
  process.exit(1);
}

const shrunk = Object.keys(baseline).filter((f) => (counts.get(f) || 0) < baseline[f]);
if (shrunk.length) {
  console.log(`${shrunk.length} baselined file(s) improved: run with --update to shrink the baseline.`);
}
console.log('Event date parsing check passed.');
}

// Run only as a script, so tests can import findEventDateParsing.
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
