import { insertEventRequestSchema } from '../../shared/schema';

const field = insertEventRequestSchema.shape.desiredEventDate;
const scheduled = insertEventRequestSchema.shape.scheduledEventDate;

describe('event date fields in the insert schema', () => {
  it('keeps the calendar day a string was written with', () => {
    expect(field.parse('2027-02-17')?.toISOString()).toBe('2027-02-17T00:00:00.000Z');
    expect(field.parse('2027-02-17T00:00:00.000Z')?.toISOString()).toBe('2027-02-17T00:00:00.000Z');
    expect(field.parse('2027-02-17T16:00:00.000Z')?.toISOString()).toBe('2027-02-17T00:00:00.000Z');
    expect(field.parse('2027-02-17 00:00:00')?.toISOString()).toBe('2027-02-17T00:00:00.000Z');
    expect(field.parse('2027-02-17T00:00:00+00:00')?.toISOString()).toBe('2027-02-17T00:00:00.000Z');
    expect(scheduled.parse('12/05/2026')?.toISOString()).toBe('2026-12-05T00:00:00.000Z');
  });

  it('empty string and null clear the date; omitted stays omitted', () => {
    expect(field.parse('')).toBeNull();
    expect(field.parse(null)).toBeNull();
    expect(field.parse(undefined)).toBeUndefined();
  });

  it('rejects malformed dates instead of silently clearing them', () => {
    for (const bad of ['2027-02-31', 'not-a-date', '2027-13-01', '2027-02-17garbage', '2027-02-17 tomorrow', '2027-02-17T25:00']) {
      expect(field.safeParse(bad).success).toBe(false);
      expect(scheduled.safeParse(bad).success).toBe(false);
    }
  });

  it('accepts Date objects as before', () => {
    const d = new Date('2027-02-17T00:00:00.000Z');
    expect(field.parse(d)?.toISOString()).toBe(d.toISOString());
  });
});
