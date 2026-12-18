jest.mock('@/lib/logger', () => ({
  logger: { log: () => {}, info: () => {}, warn: () => {}, error: () => {}, debug: () => {} },
}));

import {
  calculateActualWeeklyAverage,
  isHolidayCollectionWeek,
  recentWeeklyTrend,
} from '../analytics-utils';
import type { SandwichCollection } from '@shared/schema';

// Weeks run Friday–Thursday; collections happen on the Wednesday inside.
function col(date: string, n: number): SandwichCollection {
  return { collectionDate: date, individualSandwiches: n, hostName: 'Alpha' } as unknown as SandwichCollection;
}

describe('isHolidayCollectionWeek (by the Friday a week starts)', () => {
  it('flags the week whose collection Wednesday is the day before Thanksgiving', () => {
    // Fri Nov 21 – Thu Nov 27 2025: Wed Nov 26, Thanksgiving Nov 27
    expect(isHolidayCollectionWeek('2025-11-21')).toEqual({ excluded: true, reason: 'Thanksgiving week' });
    // The weeks either side are ordinary
    expect(isHolidayCollectionWeek('2025-11-14').excluded).toBe(false);
    expect(isHolidayCollectionWeek('2025-11-28').excluded).toBe(false);
  });

  it('flags Christmas and New Year’s weeks', () => {
    // Christmas 2025 is a Thursday: collection Wed Dec 24 is in Fri Dec 19 – Thu Dec 25
    expect(isHolidayCollectionWeek('2025-12-19').excluded).toBe(true);
    // New Year's 2026 is a Thursday: Wed Dec 31 is in Fri Dec 26 – Thu Jan 1
    expect(isHolidayCollectionWeek('2025-12-26').excluded).toBe(true);
    // A holiday ON a Wednesday: Christmas 2024 (Wed Dec 25) is in Fri Dec 20 – Thu Dec 26
    expect(isHolidayCollectionWeek('2024-12-20').excluded).toBe(true);
    expect(isHolidayCollectionWeek('2024-12-13').excluded).toBe(false);
  });
});

describe('calculateActualWeeklyAverage skips the holiday week itself, not the week after', () => {
  it('leaves out Thanksgiving week and keeps the week after it', () => {
    const collections = [col('2025-11-19', 1000), col('2025-11-26', 100), col('2025-12-03', 1000)];
    expect(calculateActualWeeklyAverage(collections)).toBe(1000);
  });
});

describe('recentWeeklyTrend (dashboard weekly chart)', () => {
  // Wednesdays Oct 1 – Dec 31 2025, 1000 a week, except a small Thanksgiving
  // week (Nov 26) and small Christmas / New Year's weeks (Dec 24, Dec 31).
  const weds: string[] = [];
  for (let d = new Date(2025, 9, 1); d <= new Date(2025, 11, 31); d.setDate(d.getDate() + 7)) {
    weds.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`);
  }
  const small = new Set(['2025-11-26', '2025-12-24', '2025-12-31']);
  const collections = weds.map((w) => col(w, small.has(w) ? 50 : 1000));
  const now = new Date(2026, 0, 15); // every week above is finished

  it('leaves holiday weeks out of the line, so Low / Avg / High ignore them', () => {
    const t = recentWeeklyTrend(collections, 12, now);
    expect(t.weeks.map((w) => w.sandwiches)).toEqual(Array(11).fill(1000));
    expect(Math.min(...t.weeks.map((w) => w.sandwiches))).toBe(1000);
  });

  it('still shows up to N ordinary weeks, reaching further back', () => {
    const t = recentWeeklyTrend(collections, 12, now);
    expect(t.weeks).toHaveLength(11); // 14 Wednesdays minus 3 holiday weeks
    expect(t.weeks[0].weekStartDate).toBe('2025-09-26');
    expect(t.weeks[t.weeks.length - 1].weekStartDate).toBe('2025-12-12');
  });

  it('says which holiday weeks were skipped inside the window', () => {
    const t = recentWeeklyTrend(collections, 12, now);
    expect(t.skipped.map((s) => s.reason)).toEqual(['Thanksgiving week', 'Christmas week', "New Year's week"]);
  });

  it('labels each point by its collection Wednesday, not the Friday the week starts', () => {
    const t = recentWeeklyTrend(collections, 12, now);
    const byWed = Object.fromEntries(t.weeks.map((w) => [w.collectionDay, w]));
    // Week before Thanksgiving: Wed Nov 19 (Fri Nov 14 – Thu Nov 20)
    expect(byWed['2025-11-19']).toMatchObject({ weekStartDate: '2025-11-14', week: 'Nov 19' });
    // Week after Thanksgiving: Wed Dec 3, not "Nov 28"
    expect(byWed['2025-12-03']).toMatchObject({ weekStartDate: '2025-11-28', week: 'Dec 3' });
    expect(byWed['2025-12-03'].weekFull).toBe('Wed Dec 3, 2025 (week of Nov 28 – Dec 4)');
    // Thanksgiving week (Wed Nov 26) is the one left out
    expect(byWed['2025-11-26']).toBeUndefined();
    expect(t.skipped[0]).toMatchObject({ collectionDay: '2025-11-26', reason: 'Thanksgiving week' });
  });

  it('leaves out the week still in progress', () => {
    const t = recentWeeklyTrend(collections, 12, new Date(2025, 11, 4, 12)); // Thu Dec 4, noon
    // Fri Nov 28 – Thu Dec 4 isn't over; Fri Nov 21 is Thanksgiving week.
    expect(t.weeks[t.weeks.length - 1].weekStartDate).toBe('2025-11-14');
  });
});
