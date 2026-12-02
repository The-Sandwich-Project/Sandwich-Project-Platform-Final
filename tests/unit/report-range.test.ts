import { parseReportRange } from '../../server/utils/report-range';

describe('parseReportRange (impact report PDF boundaries)', () => {
  it('day keys: inclusive end becomes an exclusive next-day boundary', () => {
    const r = parseReportRange('2026-11-29', '2026-12-05');
    expect(r.start.toISOString()).toBe('2026-11-29T00:00:00.000Z');
    expect(r.end.toISOString()).toBe('2026-12-06T00:00:00.000Z');
    expect(r.label).toBe('November 29, 2026 - December 5, 2026');
  });

  it('crosses Dec 31', () => {
    const r = parseReportRange('2026-12-27', '2026-12-31');
    expect(r.end.toISOString()).toBe('2027-01-01T00:00:00.000Z');
    expect(r.label).toBe('December 27, 2026 - December 31, 2026');
  });

  it('older ISO callers still work, labelled in New York time', () => {
    const r = parseReportRange('2026-11-29T05:00:00.000Z', '2026-12-06T04:59:59.999Z');
    expect(r.start.toISOString()).toBe('2026-11-29T05:00:00.000Z');
    expect(r.label).toBe('November 29, 2026 - December 5, 2026');
  });
});
