import {
  describeCollectionDateRange,
  getCollectionQuickRange,
  isCollectionDateInRange,
} from '../collection-date-range';

describe('Collections Log date range', () => {
  it('labels the SELECTED range, not the data span', () => {
    expect(
      describeCollectionDateRange({
        from: '2026-11-01',
        to: '2026-11-30',
        dataDates: ['2026-11-04', '2026-11-25'],
      })
    ).toBe('Date range: Nov 1, 2026 – Nov 30, 2026');
  });

  it('labels the This Month chip with the calendar month', () => {
    expect(
      describeCollectionDateRange({ quickRange: 'thisMonth', today: '2026-12-02', dataDates: ['2026-12-01'] })
    ).toBe('Date range: Dec 1, 2026 – Dec 31, 2026');
  });

  it('falls back to the entries span, without shifting a day', () => {
    // Before: new Date('2026-11-01') in New York printed "Oct 31, 2026".
    expect(describeCollectionDateRange({ dataDates: ['2026-12-31', '2026-11-01'] })).toBe(
      'Entries from Nov 1, 2026 – Dec 31, 2026'
    );
  });

  it('one-sided ranges', () => {
    expect(describeCollectionDateRange({ from: '2026-11-01' })).toBe('Date range: from Nov 1, 2026');
    expect(describeCollectionDateRange({ to: '2026-12-31' })).toBe('Date range: through Dec 31, 2026');
  });

  it('"To Nov 30" excludes Dec 1 and "From Nov 1" includes Nov 1', () => {
    expect(isCollectionDateInRange('2026-12-01', null, '2026-11-30')).toBe(false);
    expect(isCollectionDateInRange('2026-11-30', null, '2026-11-30')).toBe(true);
    expect(isCollectionDateInRange('2026-11-01', '2026-11-01', null)).toBe(true);
    expect(isCollectionDateInRange('2026-10-31', '2026-11-01', null)).toBe(false);
  });

  it('quick ranges across Dec 31 / Jan 1', () => {
    expect(getCollectionQuickRange('thisMonth', '2026-12-31')).toEqual({ start: '2026-12-01', end: '2026-12-31' });
    expect(getCollectionQuickRange('thisMonth', '2027-01-01')).toEqual({ start: '2027-01-01', end: '2027-01-31' });
    expect(getCollectionQuickRange('last30Days', '2027-01-01')).toEqual({ start: '2026-12-03', end: '2027-01-01' });
  });
});
