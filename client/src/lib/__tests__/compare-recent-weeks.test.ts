jest.mock('@/lib/logger', () => ({
  logger: { log: () => {}, info: () => {}, warn: () => {}, error: () => {}, debug: () => {} },
}));

import { compareRecentWeeks } from '../analytics-utils';
import type { SandwichCollection } from '@shared/schema';

// One collection per Wednesday; weeks run Friday–Thursday.
function col(date: string, n: number): SandwichCollection {
  return { collectionDate: date, individualSandwiches: n, hostName: 'Alpha' } as unknown as SandwichCollection;
}

// Wednesdays Sep 30 – Nov 25 2026 (Thanksgiving week Nov 25 may be an excluded week)
const weds = [
  '2026-09-30', '2026-10-07', '2026-10-14', '2026-10-21',
  '2026-10-28', '2026-11-04', '2026-11-11', '2026-11-18',
];

describe('compareRecentWeeks', () => {
  const collections = weds.map((d, i) => col(d, i < 4 ? 1000 : 1100));

  it('compares the last 4 countable weeks with the 4 before', () => {
    const r = compareRecentWeeks(collections, '2026-11-19', 4)!;
    expect(r.recentAvg).toBe(1100);
    expect(r.priorAvg).toBe(1000);
    expect(r.pct).toBeCloseTo(10);
    expect(r.throughDate).toBe('2026-11-19');
  });

  it('skips weeks ending after the last countable day', () => {
    // A partly logged Nov 18 week would drag the recent side down
    const withPartial = [...collections.slice(0, 7), col('2026-11-18', 200), col('2026-09-23', 1000)];
    const r = compareRecentWeeks(withPartial, '2026-11-17', 4)!;
    expect(r.throughDate).toBe('2026-11-12');
    expect(r.recentAvg).toBe(Math.round((1000 + 1100 * 3) / 4));
  });

  it('returns null without 8 countable weeks', () => {
    expect(compareRecentWeeks(collections, '2026-11-12', 4)).toBeNull();
  });

  it('skips the bucket that holds Thanksgiving week, not the one after', () => {
    // Thanksgiving 2026 is Thu Nov 26, so the excluded collection week is
    // Wed Nov 25. Its Fri–Thu bucket is Nov 20–26; Dec 2 is in Nov 27–Dec 3.
    const holiday = [
      '2026-10-07', '2026-10-14', '2026-10-21', '2026-10-28',
      '2026-11-04', '2026-11-11', '2026-11-18', '2026-11-25', '2026-12-02',
    ].map((d) => col(d, d === '2026-11-25' ? 50 : d === '2026-12-02' ? 2000 : 1000));
    const r = compareRecentWeeks(holiday, '2026-12-03', 4)!;
    // Dec 2 is counted (recent side = Dec 2, Nov 18, Nov 11, Nov 4)
    expect(r.throughDate).toBe('2026-12-03');
    expect(r.recentAvg).toBe(Math.round((2000 + 1000 * 3) / 4));
    expect(r.priorAvg).toBe(1000);
  });

  it('skips New Year\'s week when it starts in December', () => {
    // Jan 1, 2027 is in the collection week of Wed Dec 30, 2026, whose
    // Fri-Thu bucket is Dec 25-31
    const ny = [
      '2026-11-04', '2026-11-11', '2026-11-18', '2026-12-02',
      '2026-12-09', '2026-12-16', '2026-12-30', '2027-01-06', '2027-01-13',
    ].map((d) => col(d, d === '2026-12-30' ? 50 : 1000));
    const r = compareRecentWeeks(ny, '2027-01-14', 4)!;
    // Recent side = Jan 13, Jan 6, Dec 16, Dec 9 (Dec 30 skipped)
    expect(r.recentAvg).toBe(1000);
    expect(r.priorAvg).toBe(1000);
  });
});
