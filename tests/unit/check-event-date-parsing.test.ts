import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * scripts/check-event-date-parsing.mjs (npm run check:event-dates) guards
 * against new Date(eventDate), which shows date-only event fields a day early
 * in Eastern. Run the script the way CI does.
 */
const SCRIPT = path.resolve(__dirname, '../../scripts/check-event-date-parsing.mjs');
const REAL_BASELINE = path.resolve(__dirname, '../../scripts/event-date-parsing-baseline.json');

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

describe('the baseline only shrinks', () => {
  const current = JSON.parse(readFileSync(REAL_BASELINE, 'utf8')) as Record<string, number>;
  const [someFile, someCount] = Object.entries(current)[0];

  it('passes against the committed baseline', () => {
    expect(run([]).status).toBe(0);
  });

  it('--no-growth fails when the baseline has more than the base branch', () => {
    const base = tempFile('base.json', JSON.stringify({ ...current, [someFile]: someCount - 1 }));
    const result = run(['--no-growth', base]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(someFile);
  });

  it('--no-growth fails on a file the base branch did not list', () => {
    const { [someFile]: _dropped, ...rest } = current;
    const result = run(['--no-growth', tempFile('base.json', JSON.stringify(rest))]);
    expect(result.status).toBe(1);
  });

  it('--no-growth passes when the baseline matches or shrank', () => {
    expect(run(['--no-growth', tempFile('base.json', JSON.stringify(current))]).status).toBe(0);
    const bigger = { ...current, [someFile]: someCount + 5 };
    expect(run(['--no-growth', tempFile('base.json', JSON.stringify(bigger))]).status).toBe(0);
  });

  it('--update refuses to raise a count', () => {
    const lowered = { ...current, [someFile]: someCount - 1 };
    const baseline = tempFile('baseline.json', JSON.stringify(lowered));
    const result = run(['--update'], { EVENT_DATE_BASELINE: baseline });
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/Refusing to update/);
    expect(JSON.parse(readFileSync(baseline, 'utf8'))).toEqual(lowered);
  });

  it('--update lowers a count that went down', () => {
    const raised = { ...current, [someFile]: someCount + 2 };
    const baseline = tempFile('baseline.json', JSON.stringify(raised));
    expect(run(['--update'], { EVENT_DATE_BASELINE: baseline }).status).toBe(0);
    expect(JSON.parse(readFileSync(baseline, 'utf8'))).toEqual(current);
  });
});
