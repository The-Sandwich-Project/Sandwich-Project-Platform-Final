import { extractRegion, getImpactDateRange, isPlaceholderOrgName } from '../impact-report-data';

const ymd = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

describe('getImpactDateRange', () => {
  const dec2 = new Date(2026, 11, 2, 10, 0); // Wednesday

  it('this week is Sunday to Saturday, not 36 days', () => {
    const { start, end } = getImpactDateRange('this-week', dec2);
    expect(ymd(start)).toBe('2026-11-29');
    expect(ymd(end)).toBe('2026-12-05');
  });

  it('last week is the 7 days before this week', () => {
    const { start, end } = getImpactDateRange('last-week', dec2);
    expect(ymd(start)).toBe('2026-11-22');
    expect(ymd(end)).toBe('2026-11-28');
  });

  it('month, quarter and year ranges', () => {
    expect(ymd(getImpactDateRange('this-month', dec2).start)).toBe('2026-12-01');
    expect(ymd(getImpactDateRange('this-month', dec2).end)).toBe('2026-12-31');
    expect(ymd(getImpactDateRange('last-month', dec2).start)).toBe('2026-11-01');
    expect(ymd(getImpactDateRange('last-month', dec2).end)).toBe('2026-11-30');
    expect(ymd(getImpactDateRange('this-quarter', dec2).start)).toBe('2026-10-01');
    expect(ymd(getImpactDateRange('last-quarter', dec2).end)).toBe('2026-09-30');
  });

  it('handles weeks and quarters that cross a year boundary', () => {
    const jan2 = new Date(2027, 0, 2); // Saturday
    expect(ymd(getImpactDateRange('this-week', jan2).start)).toBe('2026-12-27');
    expect(ymd(getImpactDateRange('last-week', jan2).end)).toBe('2026-12-26');
    const lq = getImpactDateRange('last-quarter', jan2);
    expect(ymd(lq.start)).toBe('2026-10-01');
    expect(ymd(lq.end)).toBe('2026-12-31');
  });
});

describe('getImpactDateRange with a mocked clock (New York)', () => {
  afterEach(() => jest.useRealTimers());
  const at = (iso: string) => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date(iso));
  };
  const days = (r: { start: Date; end: Date }) =>
    Math.round((r.end.getTime() - r.start.getTime()) / 86_400_000);

  it('on Dec 2, 2026 this week and last week are 7 days each', () => {
    at('2026-12-02T15:00:00.000Z');
    const tw = getImpactDateRange('this-week');
    const lw = getImpactDateRange('last-week');
    expect([ymd(tw.start), ymd(tw.end)]).toEqual(['2026-11-29', '2026-12-05']);
    expect([ymd(lw.start), ymd(lw.end)]).toEqual(['2026-11-22', '2026-11-28']);
    expect(days(tw)).toBe(7);
    expect(days(lw)).toBe(7);
  });

  it('just before and after midnight New York time', () => {
    at('2026-11-29T04:59:59.000Z'); // Sat Nov 28, 11:59:59 PM
    expect(ymd(getImpactDateRange('this-week').start)).toBe('2026-11-22');
    at('2026-11-29T05:00:00.000Z'); // Sun Nov 29, 12:00 AM
    expect(ymd(getImpactDateRange('this-week').start)).toBe('2026-11-29');
  });

  it('Nov 1 (DST change) and Dec 31 boundaries', () => {
    at('2026-11-01T04:00:00.000Z'); // Sun Nov 1, 12:00 AM EDT
    expect(ymd(getImpactDateRange('this-week').start)).toBe('2026-11-01');
    expect(ymd(getImpactDateRange('this-week').end)).toBe('2026-11-07');
    expect(ymd(getImpactDateRange('last-month').end)).toBe('2026-10-31');
    at('2027-01-01T04:59:59.000Z'); // Dec 31, 11:59:59 PM EST
    expect(ymd(getImpactDateRange('this-year').end)).toBe('2026-12-31');
    at('2027-01-01T05:00:00.000Z'); // Jan 1, 12:00 AM EST
    expect(ymd(getImpactDateRange('this-year').start)).toBe('2027-01-01');
    expect(ymd(getImpactDateRange('last-quarter').start)).toBe('2026-10-01');
  });
});

describe('extractRegion', () => {
  it.each([
    ['123 Main St, Atlanta, GA 30301', 'Atlanta'],
    ['123 Main St, Atlanta GA 30301', 'Atlanta'],
    ['1 Peachtree St NE, Atlanta, Georgia 30303, USA', 'Atlanta'],
    ['Emory University, 201 Dowman Dr, Atlanta, GA 30322', 'Atlanta'],
    ['Sandy Springs, GA', 'Sandy Springs'],
    ['decatur', 'Decatur'],
    ['123 Peachtree St', 'Unknown'],
    ['', 'Unknown'],
    [null, 'Unknown'],
  ])('%s → %s', (address, region) => {
    expect(extractRegion(address as any)).toBe(region);
  });
});

describe('isPlaceholderOrgName', () => {
  it.each(['Test', 'test event', 'TEST - Katie', 'asdf', 'TBD', 'Sample', 'Placeholder Org', 'n/a'])('%s is a placeholder', (n) => {
    expect(isPlaceholderOrgName(n)).toBe(true);
  });
  it.each(['Contest Hall', 'Testament Church', 'Any Lab Test Now', 'Bennett Thrasher', 'Etz Chaim', '', null])('%s is real', (n) => {
    expect(isPlaceholderOrgName(n as any)).toBe(false);
  });
});
