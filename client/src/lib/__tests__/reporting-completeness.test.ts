import {
  assessReportingCompleteness,
  periodNeedsGroupCaveat,
  recentWindowStart,
  type GridWeek,
} from '../reporting-completeness';

// Sunday, Nov 29 2026. Weeks start on Wednesdays.
const today = new Date(2026, 10, 29, 12);

function week(startStr: string, rows: [string, boolean, number?][]): GridWeek {
  const s = new Date(`${startStr}T00:00:00`);
  const e = new Date(s);
  e.setDate(s.getDate() + 6);
  const endStr = `${e.getFullYear()}-${String(e.getMonth() + 1).padStart(2, '0')}-${String(e.getDate()).padStart(2, '0')}`;
  return {
    startStr,
    endStr,
    submissionStatus: rows.map(([location, hasSubmitted, sandwiches]) => ({
      location,
      hasSubmitted,
      sandwiches: sandwiches ?? 0,
    })),
  };
}

// Settled baseline weeks (before Nov 1): Alpha logs ~500 every week,
// Beta logs ~200 every other week, Rare logs once in eight weeks.
const baseline: GridWeek[] = [
  '2026-09-02', '2026-09-09', '2026-09-16', '2026-09-23',
  '2026-09-30', '2026-10-07', '2026-10-14', '2026-10-21',
].map((d, i) =>
  week(d, [
    ['Alpha', true, 480 + i * 5],
    ['Beta', i % 2 === 0, i % 2 === 0 ? 200 : 0],
    ['Rare', i === 3, i === 3 ? 100 : 0],
  ])
);

const recent: GridWeek[] = [
  week('2026-10-28', [['Alpha', true, 500], ['Beta', true, 210], ['Rare', false]]),
  week('2026-11-04', [['Alpha', true, 490], ['Beta', false], ['Rare', false]]),
  week('2026-11-11', [['Alpha', true, 505], ['Beta', true, 190], ['Rare', false]]),
  week('2026-11-18', [['Alpha', false], ['Beta', true, 205], ['Rare', false]]),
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
  it('flags missing recent host logs in month-to-date and estimates them', () => {
    const r = assessReportingCompleteness({
      weeks,
      periodStart: new Date(2026, 10, 1),
      periodEnd: new Date(2026, 10, 29, 23, 59),
      today,
    });
    expect(r.checkedFrom).toBe('2026-11-04');
    expect(r.checkedTo).toBe('2026-11-25');
    expect(r.weeksChecked).toBe(4);
    // Rare (1/8 weeks) is never expected; NewHost has no history but is expected
    expect(r.expectedLogs).toBe(4 * 2 + 1);
    // Beta 11/04, Alpha 11/18, Alpha + Beta + NewHost 11/25
    expect(r.missingLogs).toBe(5);
    expect(r.unestimatedLogs).toBe(1);
    // Baseline includes the settled Oct 28 week: Alpha median 500 × rate 1,
    // twice; Beta median 200 × rate 5/9, twice
    expect(r.estimatedOutstanding).toBe(Math.round(500 * 2 + 200 * (5 / 9) * 2));
    expect(r.byWeek[0].startStr).toBe('2026-11-25');
    expect(r.byWeek[0].missing.map((m) => m.location)).toEqual(['Alpha', 'Beta', 'NewHost']);
  });

  it('ignores weeks outside the period', () => {
    const r = assessReportingCompleteness({
      weeks,
      periodStart: new Date(2026, 10, 23),
      periodEnd: new Date(2026, 10, 29, 23, 59),
      today,
    });
    expect(r.weeksChecked).toBe(1);
    expect(r.missingLogs).toBe(3);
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
    expect(r.estimatedOutstanding).toBe(0);
  });

  it('only owes the remainder for a partial log', () => {
    const r = assessReportingCompleteness({
      weeks: [
        ...baseline,
        week('2026-11-25', [['Alpha', false, 300], ['Beta', true, 200], ['Rare', true, 50]]),
      ],
      periodStart: new Date(2026, 10, 25),
      periodEnd: new Date(2026, 10, 29),
      today,
    });
    expect(r.missingLogs).toBe(1);
    expect(r.estimatedOutstanding).toBe(Math.round(497.5 - 300));
  });
});

describe('periodNeedsGroupCaveat', () => {
  it('applies to periods ending in the last 30 days', () => {
    expect(periodNeedsGroupCaveat(new Date(2026, 10, 29), today)).toBe(true);
    expect(periodNeedsGroupCaveat(new Date(2026, 9, 31), today)).toBe(true);
    expect(periodNeedsGroupCaveat(new Date(2026, 8, 30), today)).toBe(false);
  });
});
