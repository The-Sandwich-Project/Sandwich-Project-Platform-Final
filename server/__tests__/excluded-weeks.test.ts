import { isInExcludedWeek, getExcludedWeeksInRange, getExcludedWeeksInMonth, getActiveCollectionWeeksInMonth, getExcludedWeeksStartingInYear, getExcludedWeekRanges } from '../utils/excluded-weeks';

describe('excluded weeks across the year boundary', () => {
  // Jan 1, 2027 is a Friday, so New Year's week is Wed Dec 30, 2026 – Tue Jan 5, 2027
  it('treats every day of New Year\'s week as excluded', () => {
    for (const d of ['2026-12-30', '2026-12-31', '2027-01-01', '2027-01-04', '2027-01-05']) {
      expect(isInExcludedWeek(d)).toEqual({ excluded: true, reason: "New Year's week" });
    }
  });

  it('leaves the regular weeks around it alone', () => {
    // Tue Dec 29 is the last day of Christmas week, so check the day before
    // that week and the day after New Year's week
    expect(isInExcludedWeek('2026-12-22').excluded).toBe(false);
    expect(isInExcludedWeek('2027-01-06').excluded).toBe(false);
  });

  it('still catches holidays that were already handled', () => {
    expect(isInExcludedWeek('2026-11-25').reason).toBe('Thanksgiving week');
    expect(isInExcludedWeek('2026-12-23').reason).toBe('Christmas week');
    // Jan 1, 2026 is a Thursday: its week starts Wed Dec 31, 2025
    expect(isInExcludedWeek('2025-12-31').reason).toBe("New Year's week");
    expect(isInExcludedWeek('2026-01-02').reason).toBe("New Year's week");
  });

  it('lists New Year\'s week in a range that ends in December', () => {
    expect(getExcludedWeeksInRange('2026-12-01', '2026-12-31')).toEqual(['2026-12-23', '2026-12-30']);
  });

  it('counts New Year\'s week in December when it starts there', () => {
    expect(getExcludedWeeksInMonth(2026, 12).map((w) => w.wednesday)).toEqual(['2026-12-23', '2026-12-30']);
    // Dec 2026 has 5 Wednesdays (2, 9, 16, 23, 30); Christmas and New Year's are off
    expect(getActiveCollectionWeeksInMonth(2026, 12)).toBe(3);
    // and January 2027 doesn't count it again
    expect(getExcludedWeeksInMonth(2027, 1)).toEqual([]);
  });

  it('lists each excluded week once per year by its Wednesday', () => {
    const weds = getExcludedWeeksStartingInYear(2026).map((w) => w.wednesday);
    expect(new Set(weds).size).toBe(weds.length);
    expect(weds.every((w) => w.startsWith('2026-'))).toBe(true);
    expect(weds).toContain('2026-12-30');
    expect(weds).not.toContain('2025-12-31');
  });
});

describe('getExcludedWeekRanges', () => {
  it("includes New Year's week for a range that starts in January", () => {
    expect(getExcludedWeekRanges('2027-01-02', '2027-01-31')).toEqual([
      { start: '2026-12-30', end: '2027-01-05', reason: "New Year's week" },
    ]);
  });
  it('includes it for a range that ends in December', () => {
    expect(getExcludedWeekRanges('2026-12-20', '2026-12-31').map((r) => r.start)).toEqual([
      '2026-12-23',
      '2026-12-30',
    ]);
  });
});
