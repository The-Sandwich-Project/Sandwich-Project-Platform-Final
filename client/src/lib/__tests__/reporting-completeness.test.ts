import {
  assessReportingCompleteness,
  lastCountableDay,
  periodNeedsGroupCaveat,
  recentWindowStart,
  type GridWeek,
} from '../reporting-completeness';

// Sunday, Nov 29 2026. Weeks start on Wednesdays. The week of Wed Nov 25 is
// Thanksgiving week, a planned no-collection week, so it's never checked.
const today = new Date(2026, 10, 29, 12);

function week(startStr: string, rows: [string, boolean][]): GridWeek {
  const s = new Date(`${startStr}T00:00:00`);
  const e = new Date(s);
  e.setDate(s.getDate() + 6);
  const endStr = `${e.getFullYear()}-${String(e.getMonth() + 1).padStart(2, '0')}-${String(e.getDate()).padStart(2, '0')}`;
  return {
    startStr,
    endStr,
    submissionStatus: rows.map(([location, hasSubmitted]) => ({ location, hasSubmitted })),
  };
}

// Settled baseline weeks (before Nov 1): Alpha logs every week, Beta every
// other week, Rare once in eight weeks.
const baseline: GridWeek[] = [
  '2026-09-02', '2026-09-09', '2026-09-16', '2026-09-23',
  '2026-09-30', '2026-10-07', '2026-10-14', '2026-10-21',
].map((d, i) =>
  week(d, [
    ['Alpha', true],
    ['Beta', i % 2 === 0],
    ['Rare', i === 3],
  ])
);

const recent: GridWeek[] = [
  week('2026-10-28', [['Alpha', true], ['Beta', true], ['Rare', false]]),
  week('2026-11-04', [['Alpha', true], ['Beta', false], ['Rare', false]]),
  week('2026-11-11', [['Alpha', true], ['Beta', true], ['Rare', false]]),
  week('2026-11-18', [['Alpha', false], ['Beta', true], ['Rare', false]]),
  week('2026-11-25', [['Alpha', false], ['Beta', false], ['Rare', false], ['NewHost', false]]),
];

const weeks = [...recent, ...baseline].reverse();

describe('recentWindowStart', () => {
  it('uses the 1st of the month late in the month', () => {
    expect(recentWindowStart(today)).toBe('2026-11-01');
  });
  it('reaches back at least four weeks early in the month', () => {
    expect(recentWindowStart(new Date(2026, 11, 3))).toBe('2026-11-06');
  });
});

describe('assessReportingCompleteness', () => {
  it('lists missing recent host logs in month-to-date by week', () => {
    const r = assessReportingCompleteness({
      weeks,
      periodStart: new Date(2026, 10, 1),
      periodEnd: new Date(2026, 10, 29, 23, 59),
      today,
    });
    // Thanksgiving week (Nov 25) is skipped
    expect(r.checkedFrom).toBe('2026-11-04');
    expect(r.checkedTo).toBe('2026-11-18');
    expect(r.weeksChecked).toBe(3);
    // Rare (1/8 weeks) is never expected
    expect(r.expectedLogs).toBe(3 * 2);
    // Beta 11/04, Alpha 11/18
    expect(r.missingLogs).toBe(2);
    expect(r.byWeek[0].startStr).toBe('2026-11-18');
    expect(r.byWeek[0].missing).toEqual(['Alpha']);
    // Beta's 11/04 gap is the earliest, so only Nov 1–3 is fully logged
    expect(r.completeThrough).toBe('2026-11-03');
  });

  it('checks weeks that overlap the period and ignores the rest', () => {
    const r = assessReportingCompleteness({
      weeks,
      periodStart: new Date(2026, 10, 23),
      periodEnd: new Date(2026, 10, 29, 23, 59),
      today,
    });
    // Nov 23–24 belong to the week of Nov 18, which overlaps the range and
    // is missing Alpha, so it's checked and nothing counts as fully logged.
    // Thanksgiving week is skipped.
    expect(r.weeksChecked).toBe(1);
    expect(r.missingLogs).toBe(1);
    expect(r.completeThrough).toBeNull();
  });

  it('lists a missing log from a week that starts before a mid-week range', () => {
    // Range starts Thursday Nov 19; Alpha's Nov 18–24 week overlaps it
    const r = assessReportingCompleteness({
      weeks: [
        ...baseline,
        week('2026-11-11', [['Alpha', true], ['Beta', true]]),
        week('2026-11-18', [['Alpha', false], ['Beta', true]]),
        week('2026-11-25', [['Alpha', true], ['Beta', true]]),
      ],
      periodStart: new Date(2026, 10, 19),
      periodEnd: new Date(2026, 10, 29, 23, 59),
      today,
    });
    expect(r.byWeek.map((w) => w.startStr)).toEqual(['2026-11-18']);
    expect(r.byWeek[0].missing).toEqual(['Alpha']);
    // Even though the later week is complete, the range isn't fully logged
    expect(r.completeThrough).toBeNull();
  });

  it('has no fully logged date when the gap starts in the first week', () => {
    const r = assessReportingCompleteness({
      weeks,
      periodStart: new Date(2026, 10, 18),
      periodEnd: new Date(2026, 10, 29, 23, 59),
      today,
    });
    expect(r.missingLogs).toBe(1);
    expect(r.completeThrough).toBeNull();
  });

  it('does not expect logs in a planned no-collection week', () => {
    // Nobody logged Thanksgiving week; that's not missing, and it doesn't
    // hold back the fully logged date for the weeks before it
    const r = assessReportingCompleteness({
      weeks: [
        ...baseline,
        week('2026-11-04', [['Alpha', true], ['Beta', true]]),
        week('2026-11-11', [['Alpha', true], ['Beta', true]]),
        week('2026-11-18', [['Alpha', true], ['Beta', true]]),
        week('2026-11-25', [['Alpha', false], ['Beta', false]]),
      ],
      periodStart: new Date(2026, 10, 1),
      periodEnd: new Date(2026, 10, 29, 23, 59),
      today,
    });
    expect(r.weeksChecked).toBe(3);
    expect(r.missingLogs).toBe(0);
    expect(r.byWeek).toEqual([]);
    expect(r.completeThrough).toBeNull();
  });

  it('does not count holiday weeks against how often a host logs', () => {
    // Settled history before the recent window (from Jan 25): Christmas
    // (Dec 23) and New Year's (Dec 30) weeks are planned breaks. Counting
    // them, Gamma logged 1 of 5 weeks (20%, below the 25% bar) and would
    // never be expected; skipping them it's 1 of 3, so a gap is listed.
    const feb = new Date(2027, 1, 21, 12);
    const r = assessReportingCompleteness({
      weeks: [
        week('2026-12-23', [['Gamma', false]]),
        week('2026-12-30', [['Gamma', false]]),
        week('2027-01-06', [['Gamma', true]]),
        week('2027-01-13', [['Gamma', false]]),
        week('2027-01-20', [['Gamma', false]]),
        week('2027-02-03', [['Gamma', false]]),
      ],
      periodStart: new Date(2027, 1, 1),
      periodEnd: new Date(2027, 1, 21, 23, 59),
      today: feb,
    });
    expect(r.byWeek.map((w) => w.startStr)).toEqual(['2027-02-03']);
    expect(r.byWeek[0].missing).toEqual(['Gamma']);
  });

  it('skips New Year\'s week when it starts in December', () => {
    // Jan 1, 2027 falls in the week of Wed Dec 30, 2026
    const jan = new Date(2027, 0, 10, 12);
    const r = assessReportingCompleteness({
      weeks: [
        week('2026-12-02', [['Alpha', true]]),
        week('2026-12-09', [['Alpha', true]]),
        week('2026-12-16', [['Alpha', true]]),
        week('2026-12-23', [['Alpha', false]]),
        week('2026-12-30', [['Alpha', false]]),
        week('2027-01-06', [['Alpha', true]]),
      ],
      periodStart: new Date(2026, 11, 28),
      periodEnd: new Date(2027, 0, 10, 23, 59),
      today: jan,
    });
    expect(r.missingLogs).toBe(0);
    expect(r.weeksChecked).toBe(1);
  });

  it('does not treat old skipped weeks as missing', () => {
    const r = assessReportingCompleteness({
      weeks,
      periodStart: new Date(2026, 8, 1),
      periodEnd: new Date(2026, 9, 25),
      today,
    });
    expect(r.weeksChecked).toBe(0);
    expect(r.missingLogs).toBe(0);
    expect(r.completeThrough).toBeNull();
  });

  it('compares through the end of the last fully logged week', () => {
    const r = assessReportingCompleteness({
      weeks: [
        ...baseline,
        week('2026-11-04', [['Alpha', true], ['Beta', true]]),
        week('2026-11-11', [['Alpha', true], ['Beta', true]]),
        week('2026-11-18', [['Alpha', false], ['Beta', true]]),
        week('2026-11-25', [['Alpha', false], ['Beta', false]]),
      ],
      periodStart: new Date(2026, 10, 1),
      periodEnd: new Date(2026, 10, 29, 23, 59),
      today,
    });
    // Alpha 11/18; Thanksgiving week isn't counted
    expect(r.missingLogs).toBe(1);
    expect(r.completeThrough).toBe('2026-11-17');
  });
});

describe('periodNeedsGroupCaveat', () => {
  it('applies to periods ending in the last 30 days', () => {
    expect(periodNeedsGroupCaveat(new Date(2026, 10, 29), today)).toBe(true);
    expect(periodNeedsGroupCaveat(new Date(2026, 9, 31), today)).toBe(true);
    expect(periodNeedsGroupCaveat(new Date(2026, 8, 30), today)).toBe(false);
  });
});

describe('lastCountableDay', () => {
  it('is yesterday when nothing is missing', () => {
    expect(lastCountableDay(null, today)).toBe('2026-11-28');
  });
  it('pulls back to the last fully logged date', () => {
    expect(lastCountableDay('2026-11-17', today)).toBe('2026-11-17');
  });
  it('never goes past yesterday', () => {
    expect(lastCountableDay('2026-11-29', today)).toBe('2026-11-28');
  });
});
