import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * scripts/check-event-date-parsing.mjs (npm run check:event-dates) guards
 * against new Date(eventDate), which shows date-only event fields a day early
 * in Eastern. Run the script the way CI does.
 */
const SCRIPT = path.resolve(__dirname, '../../scripts/check-event-date-parsing.mjs');

function find(source: string): { line: number; text: string }[] {
  const code = `import { findEventDateParsing } from ${JSON.stringify(SCRIPT)};
    process.stdout.write(JSON.stringify(findEventDateParsing(process.argv[1])));`;
  return JSON.parse(execFileSync('node', ['--input-type=module', '-e', code, source], { encoding: 'utf8' }));
}

function run(args: string[], env: Record<string, string> = {}) {
  return spawnSync('node', [SCRIPT, ...args], { encoding: 'utf8', env: { ...process.env, ...env } });
}

function tempFile(name: string, contents: string) {
  const file = path.join(mkdtempSync(path.join(os.tmpdir(), 'event-dates-')), name);
  writeFileSync(file, contents);
  return file;
}

describe('findEventDateParsing', () => {
  it('flags new Date() and parseISO() on event-date fields', () => {
    const hits = find(
      [
        'const a = new Date(event.scheduledEventDate);',
        'const b = parseISO(req.desiredEventDate);',
        'const c = new Date(getEffectiveEventDate(e)!);',
      ].join('\n')
    );
    expect(hits.map((h) => h.line)).toEqual([1, 2, 3]);
  });

  it('flags a call split across lines, reporting the line it starts on', () => {
    const hits = find(
      ['const x = 1;', 'const label = new Date(', '  event.scheduledEventDate', ').toLocaleDateString();'].join('\n')
    );
    expect(hits).toEqual([{ line: 2, text: 'new Date( event.scheduledEventDate' }]);
  });

  it('flags a variable holding an event date when it is parsed or has a time glued on', () => {
    const hits = find(
      [
        'const displayDate = getEffectiveEventDate(request);',
        "const a = new Date(displayDate + 'T00:00:00');",
        'const b = parseDateOnly(displayDate);',
        'const when = event.scheduledEventDate;',
        'const c = new Date(when).getTime();',
        'const ok = parseEventDate(displayDate);',
      ].join('\n')
    );
    expect(hits.map((h) => h.line)).toEqual([2, 3, 5]);
  });

  it('flags parseDateOnly on the client except for today', () => {
    const hits = find(
      ['const today = parseDateOnly(getTodayString());', 'const d = parseDateOnly(dateString);'].join('\n')
    );
    expect(hits.map((h) => h.line)).toEqual([2]);
  });

  it('ignores comment lines and safe helpers', () => {
    const hits = find(
      [
        '// const d = new Date(event.scheduledEventDate);',
        ' * new Date(event.desiredEventDate) is wrong',
        'const d = parseEventDate(event.scheduledEventDate);',
        'const t = new Date(event.createdAt);',
      ].join('\n')
    );
    expect(hits).toEqual([]);
  });
});

/**
 * A fixture project with one unsafe call, so these don't depend on how many
 * the real codebase has left.
 */
function fixtureProject(unsafeCalls: number) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'event-dates-root-'));
  mkdirSync(path.join(root, 'client', 'src'), { recursive: true });
  const lines = Array.from({ length: unsafeCalls }, (_, i) => `const d${i} = new Date(event.scheduledEventDate);`);
  writeFileSync(path.join(root, 'client', 'src', 'card.tsx'), lines.join('\n') + '\n');
  return root;
}
const FILE = 'client/src/card.tsx';

describe('the baseline only shrinks', () => {
  it('the real codebase passes against its committed baseline', () => {
    expect(run([]).status).toBe(0);
  });

  it('fails when a file has more unsafe calls than baselined', () => {
    const root = fixtureProject(2);
    const baseline = tempFile('baseline.json', JSON.stringify({ [FILE]: 1 }));
    const result = run([], { EVENT_DATE_ROOT: root, EVENT_DATE_BASELINE: baseline });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(`${FILE}  (baselined 1, now 2)`);
  });

  describe('--no-growth (CI, against the base branch)', () => {
    const committed = { [FILE]: 2 };
    const check = (base: object) =>
      run(['--no-growth', tempFile('base.json', JSON.stringify(base))], {
        EVENT_DATE_BASELINE: tempFile('baseline.json', JSON.stringify(committed)),
      });

    it('fails when a count went up', () => {
      const result = check({ [FILE]: 1 });
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(FILE);
    });

    it('fails on a file the base branch did not list', () => {
      expect(check({}).status).toBe(1);
    });

    it('passes when the baseline matches or shrank', () => {
      expect(check({ [FILE]: 2 }).status).toBe(0);
      expect(check({ [FILE]: 5 }).status).toBe(0);
    });
  });

  describe('--update', () => {
    it('refuses to raise a count, and leaves the baseline alone', () => {
      const root = fixtureProject(2);
      const baseline = tempFile('baseline.json', JSON.stringify({ [FILE]: 1 }));
      const result = run(['--update'], { EVENT_DATE_ROOT: root, EVENT_DATE_BASELINE: baseline });
      expect(result.status).toBe(1);
      expect(result.stderr).toMatch(/Refusing to update/);
      expect(JSON.parse(readFileSync(baseline, 'utf8'))).toEqual({ [FILE]: 1 });
    });

    it('lowers a count that went down, and drops files that are clean', () => {
      const root = fixtureProject(1);
      const baseline = tempFile('baseline.json', JSON.stringify({ [FILE]: 3, 'client/src/gone.tsx': 2 }));
      expect(run(['--update'], { EVENT_DATE_ROOT: root, EVENT_DATE_BASELINE: baseline }).status).toBe(0);
      expect(JSON.parse(readFileSync(baseline, 'utf8'))).toEqual({ [FILE]: 1 });
    });
  });
});
