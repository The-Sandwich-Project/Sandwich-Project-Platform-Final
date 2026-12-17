/**
 * Shared date helpers. Run under several process timezones
 * (TZ=UTC / America/New_York / Pacific/Kiritimati): every result must be the
 * same, because none of them may depend on the machine's timezone.
 */
import {
  countDaysInRange,
  formatDateOnly,
  formatDateTimeInAppTz,
  formatRelativeTime,
  getPresetDateRange,
  getTodayString,
  isDateOnlyField,
  isPlausibleYear,
  parseDateOnly,
  parseTimestamp,
  toDateOnlyKey,
} from '../../shared/date-utils';

afterEach(() => jest.useRealTimers());

describe('toDateOnlyKey / formatDateOnly (date-only values)', () => {
  it.each([
    ['2027-02-17', '2027-02-17'],
    ['2027-02-17T00:00:00.000Z', '2027-02-17'],
    ['2027-02-17 00:00:00', '2027-02-17'],
    ['2027-02-17T12:00:00.000Z', '2027-02-17'],
  ])('%s → %s', (input, key) => {
    expect(toDateOnlyKey(input)).toBe(key);
  });

  it('reads a Date by its UTC day (how date-only timestamps are stored)', () => {
    expect(toDateOnlyKey(new Date('2027-02-17T00:00:00.000Z'))).toBe('2027-02-17');
  });

  it('rejects garbage and impossible days', () => {
    expect(toDateOnlyKey('2027-02-30')).toBeNull();
    expect(toDateOnlyKey('soon')).toBeNull();
    expect(toDateOnlyKey(null)).toBeNull();
  });

  it('request #1351033: desired date shows Feb 17, never Feb 16 7 PM', () => {
    expect(formatDateOnly('2027-02-17T00:00:00.000Z')).toBe('Feb 17, 2027');
    expect(
      formatDateOnly('2027-02-17T00:00:00.000Z', { month: 'long', day: 'numeric', year: 'numeric' })
    ).toBe('February 17, 2027');
  });

  it('knows which fields are date-only', () => {
    expect(isDateOnlyField('desiredEventDate')).toBe(true);
    expect(isDateOnlyField('desired_event_date')).toBe(true);
    expect(isDateOnlyField('collectionDate')).toBe(true);
    // Display labels (what the audit log passes) and driver/recipient date pickers
    expect(isDateOnlyField('Desired Event Date')).toBe(true);
    expect(isDateOnlyField('Scheduled Event Date')).toBe(true);
    for (const f of ['unavailableStartDate', 'checkInDate', 'contractSignedDate', 'sharedPostDate', 'surveySubmittedDate', 'partnershipStartDate']) {
      expect(isDateOnlyField(f)).toBe(true);
    }
    expect(isDateOnlyField('createdAt')).toBe(false);
    expect(isDateOnlyField('toolkitSentDate')).toBe(false);
    expect(isDateOnlyField('socialMediaPostCompletedDate')).toBe(true);
    expect(isDateOnlyField('actualSandwichCountRecordedDate')).toBe(true);
    expect(isDateOnlyField('followUpOneDayDate')).toBe(false); // completion instant
  });
});

describe('parseTimestamp / formatRelativeTime (instants)', () => {
  const now = new Date('2026-12-02T19:33:00.000Z'); // 2:33 PM in New York

  it('treats a zoneless SQL timestamp as UTC', () => {
    expect(parseTimestamp('2026-12-02 19:30:00')?.toISOString()).toBe('2026-12-02T19:30:00.000Z');
    expect(parseTimestamp('2026-12-02T19:30:00.123')?.toISOString()).toBe('2026-12-02T19:30:00.123Z');
    expect(parseTimestamp('2026-12-02T19:30:00.000Z')?.toISOString()).toBe('2026-12-02T19:30:00.000Z');
  });

  it('symptom 1: someone active 3 minutes ago reads "a few minutes ago"', () => {
    expect(formatRelativeTime('2026-12-02 19:30:00', now)).toBe('a few minutes ago');
    expect(formatRelativeTime('2026-12-02T19:30:00.000Z', now)).toBe('a few minutes ago');
  });

  it('never says "in X hours" for a past event', () => {
    expect(formatRelativeTime('2026-12-03T00:30:00.000Z', now)).toBe('just now');
    expect(formatRelativeTime('2026-12-03T00:30:00.000Z', now, { allowFuture: true })).toBe('in 4 hours');
  });

  it('scales up', () => {
    expect(formatRelativeTime('2026-12-02T19:32:40.000Z', now)).toBe('just now');
    expect(formatRelativeTime('2026-12-02T19:13:00.000Z', now)).toBe('20 minutes ago');
    expect(formatRelativeTime('2026-12-02T16:33:00.000Z', now)).toBe('3 hours ago');
    expect(formatRelativeTime('2026-11-30T19:33:00.000Z', now)).toBe('2 days ago');
    expect(formatRelativeTime('2026-11-01T19:33:00.000Z', now)).toBe('Nov 1, 2026');
  });

  it('formats instants in New York time', () => {
    expect(formatDateTimeInAppTz('2026-12-02 19:30:00')).toBe('Dec 2, 2026, 2:30 PM');
    expect(formatDateTimeInAppTz('2026-12-03T03:30:00.000Z')).toBe('Dec 2, 2026, 10:30 PM');
  });
});

describe('getPresetDateRange (on Dec 2, 2026, a Wednesday)', () => {
  const today = '2026-12-02';

  it('This Week and Last Week are 7 days, Sunday to Saturday', () => {
    const tw = getPresetDateRange('this-week', today)!;
    const lw = getPresetDateRange('last-week', today)!;
    expect(tw).toEqual({ start: '2026-11-29', end: '2026-12-05' });
    expect(lw).toEqual({ start: '2026-11-22', end: '2026-11-28' });
    expect(countDaysInRange(tw)).toBe(7);
    expect(countDaysInRange(lw)).toBe(7);
  });

  it('months and quarters', () => {
    expect(getPresetDateRange('this-month', today)).toEqual({ start: '2026-12-01', end: '2026-12-31' });
    expect(getPresetDateRange('last-month', today)).toEqual({ start: '2026-11-01', end: '2026-11-30' });
    expect(getPresetDateRange('this-quarter', today)).toEqual({ start: '2026-10-01', end: '2026-12-31' });
    expect(getPresetDateRange('last-quarter', today)).toEqual({ start: '2026-07-01', end: '2026-09-30' });
    expect(getPresetDateRange('last-30-days', today)).toEqual({ start: '2026-11-03', end: '2026-12-02' });
  });

  it('every week preset is 7 days on every day of the year', () => {
    let d = '2026-01-01';
    for (let i = 0; i < 400; i++) {
      for (const p of ['this-week', 'last-week'] as const) {
        expect(countDaysInRange(getPresetDateRange(p, d)!)).toBe(7);
      }
      const dt = new Date(`${d}T12:00:00Z`);
      dt.setUTCDate(dt.getUTCDate() + 1);
      d = dt.toISOString().slice(0, 10);
    }
  });

  it('a Monday week start is honored when asked for', () => {
    expect(getPresetDateRange('this-week', today, 1)).toEqual({ start: '2026-11-30', end: '2026-12-06' });
  });
});

describe('mocked clock around New York midnight', () => {
  const at = (iso: string) => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date(iso));
  };

  it('11:59 PM Dec 1 in New York is still Dec 1 (UTC is already Dec 2)', () => {
    at('2026-12-02T04:59:59.000Z');
    expect(getTodayString()).toBe('2026-12-01');
    expect(getPresetDateRange('this-week')).toEqual({ start: '2026-11-29', end: '2026-12-05' });
    expect(getPresetDateRange('this-month')).toEqual({ start: '2026-12-01', end: '2026-12-31' });
  });

  it('12:00 AM Dec 2 in New York is Dec 2', () => {
    at('2026-12-02T05:00:00.000Z');
    expect(getTodayString()).toBe('2026-12-02');
  });

  it('Nov 1, 2026 boundary (also the day DST ends)', () => {
    at('2026-11-01T03:59:59.000Z'); // Oct 31, 11:59:59 PM EDT
    expect(getTodayString()).toBe('2026-10-31');
    expect(getPresetDateRange('this-week')).toEqual({ start: '2026-10-25', end: '2026-10-31' });
    expect(getPresetDateRange('this-month')).toEqual({ start: '2026-10-01', end: '2026-10-31' });

    at('2026-11-01T04:00:00.000Z'); // Nov 1, 12:00 AM EDT
    expect(getTodayString()).toBe('2026-11-01');
    expect(getPresetDateRange('this-week')).toEqual({ start: '2026-11-01', end: '2026-11-07' });
    expect(getPresetDateRange('last-week')).toEqual({ start: '2026-10-25', end: '2026-10-31' });
    expect(getPresetDateRange('last-month')).toEqual({ start: '2026-10-01', end: '2026-10-31' });

    at('2026-11-08T04:59:59.000Z'); // Nov 7, 11:59:59 PM EST (after the switch)
    expect(getTodayString()).toBe('2026-11-07');
    expect(getPresetDateRange('this-week')).toEqual({ start: '2026-11-01', end: '2026-11-07' });
  });

  it('Dec 31 → Jan 1 boundary', () => {
    at('2027-01-01T04:59:59.000Z'); // Dec 31, 11:59:59 PM EST
    expect(getTodayString()).toBe('2026-12-31');
    expect(getPresetDateRange('this-week')).toEqual({ start: '2026-12-27', end: '2027-01-02' });
    expect(getPresetDateRange('this-quarter')).toEqual({ start: '2026-10-01', end: '2026-12-31' });
    expect(getPresetDateRange('this-year')).toEqual({ start: '2026-01-01', end: '2026-12-31' });

    at('2027-01-01T05:00:00.000Z'); // Jan 1, 12:00 AM EST
    expect(getTodayString()).toBe('2027-01-01');
    expect(getPresetDateRange('this-week')).toEqual({ start: '2026-12-27', end: '2027-01-02' });
    expect(getPresetDateRange('last-week')).toEqual({ start: '2026-12-20', end: '2026-12-26' });
    expect(getPresetDateRange('last-month')).toEqual({ start: '2026-12-01', end: '2026-12-31' });
    expect(getPresetDateRange('last-quarter')).toEqual({ start: '2026-10-01', end: '2026-12-31' });
    expect(getPresetDateRange('last-year')).toEqual({ start: '2026-01-01', end: '2026-12-31' });
  });
});

describe('isPlausibleYear (rejects half-typed years from a date box)', () => {
  it('rejects the years a date box reports while 2026 is being typed', () => {
    for (const partial of ['0001-01-01', '0002-08-29', '0020-08-29', '0202-08-29']) {
      expect(isPlausibleYear(parseDateOnly(partial)!)).toBe(false);
    }
  });

  it('accepts real event years, including an old one like 2007', () => {
    for (const real of ['2007-06-17', '2026-08-29', '2027-03-01']) {
      expect(isPlausibleYear(parseDateOnly(real)!)).toBe(true);
    }
  });

  it('rejects far-future typos', () => {
    expect(isPlausibleYear(parseDateOnly('2202-08-29')!)).toBe(false);
  });
});
