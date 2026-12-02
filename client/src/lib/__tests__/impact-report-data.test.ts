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
