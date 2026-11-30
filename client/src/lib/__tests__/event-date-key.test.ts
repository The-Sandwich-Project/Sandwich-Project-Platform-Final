// jest.config.client.js runs this in America/New_York, where the bug showed.

import { addDays, format } from 'date-fns';
import {
  eventDateKey,
  eventDateTime,
  eventDayStart,
  formatDateForDisplay,
  formatEventDay,
  groupByEventDate,
} from '../date-utils';

/**
 * Team Availability's list view showed scheduled events one day early (Girl
 * Scout Troop 25211 under Dec 1 instead of Dec 2) because it ran the API's
 * UTC-midnight date through `new Date()`. Both views must land on the source
 * record's day.
 */
describe('eventDateKey / groupByEventDate (Team Availability regression)', () => {
  // As /api/availability/events serializes them (timestamp column → UTC midnight)
  const events = [
    { id: 1, organizationName: 'Girl Scout Troop 25211', scheduledEventDate: '2026-12-02T00:00:00.000Z' },
    { id: 2, organizationName: 'Olin', scheduledEventDate: '2026-12-03T00:00:00.000Z' },
    { id: 3, organizationName: 'Any Lab Test Now', scheduledEventDate: '2026-12-04T00:00:00.000Z' },
  ];

  it('runs in Eastern time, where the old code shifted the day', () => {
    // Guard: if TZ didn't take, this test wouldn't catch the bug.
    expect(format(new Date('2026-12-02T00:00:00.000Z'), 'yyyy-MM-dd')).toBe('2026-12-01');
  });

  it('keys each event to its stored calendar day', () => {
    expect(eventDateKey('2026-12-02T00:00:00.000Z')).toBe('2026-12-02');
    expect(eventDateKey('2026-12-02')).toBe('2026-12-02');
    expect(eventDateKey('2026-12-02 00:00:00')).toBe('2026-12-02');
    expect(eventDateKey('2026-12-02T12:00:00.000Z')).toBe('2026-12-02');
    expect(eventDateKey(new Date('2026-12-02T00:00:00.000Z'))).toBe('2026-12-02');
    expect(eventDateKey(null)).toBeNull();
  });

  // The calendar grid was already right; this guards it now that it shares the helper.
  it('calendar view: each event appears in its own day column', () => {
    const grouped = groupByEventDate(events, (e) => e.scheduledEventDate);
    const sunday = new Date(2026, 10, 29); // week of Nov 29, 2026, local
    const columns = Array.from({ length: 7 }, (_, i) => addDays(sunday, i));
    const byColumn = Object.fromEntries(
      columns.map((day) => [
        format(day, 'EEE MMM d'),
        (grouped[format(day, 'yyyy-MM-dd')] || []).map((e) => e.organizationName),
      ])
    );

    expect(byColumn['Tue Dec 1']).toEqual([]);
    expect(byColumn['Wed Dec 2']).toEqual(['Girl Scout Troop 25211']);
    expect(byColumn['Thu Dec 3']).toEqual(['Olin']);
    expect(byColumn['Fri Dec 4']).toEqual(['Any Lab Test Now']);
  });

  // The list view is where the bug was: headings came out a day early.
  it('list view: day headings match the source date', () => {
    const grouped = groupByEventDate(events, (e) => e.scheduledEventDate);
    const headings = Object.keys(grouped)
      .sort()
      .map((key) => [formatDateForDisplay(key), grouped[key].map((e) => e.organizationName)]);

    expect(headings).toEqual([
      ['Wednesday, December 2, 2026', ['Girl Scout Troop 25211']],
      ['Thursday, December 3, 2026', ['Olin']],
      ['Friday, December 4, 2026', ['Any Lab Test Now']],
    ]);
  });
});

/**
 * The same shift in dialogs and previews: the SMS preview, reschedule and
 * delete dialogs, and the contact-organizer email all built their date text
 * with new Date(eventDate).toLocaleDateString().
 */
describe('formatEventDay', () => {
  const utcMidnight = '2026-12-02T00:00:00.000Z';

  it('the old pattern shows the day before in Eastern', () => {
    expect(new Date(utcMidnight).toLocaleDateString('en-US')).toBe('12/1/2026');
  });

  it('shows the stored day with default and custom options', () => {
    expect(formatEventDay(utcMidnight)).toBe('12/2/2026');
    expect(formatEventDay(utcMidnight, { month: 'long', day: 'numeric', year: 'numeric' })).toBe(
      'December 2, 2026'
    );
    expect(
      formatEventDay(utcMidnight, { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })
    ).toBe('Wednesday, December 2, 2026');
    expect(formatEventDay('2026-12-02', { weekday: 'short', month: 'short', day: 'numeric' })).toBe(
      'Wed, Dec 2'
    );
  });

  it('returns an empty string when there is no date', () => {
    expect(formatEventDay(null)).toBe('');
    expect(formatEventDay('')).toBe('');
    expect(formatEventDay('not a date')).toBe('');
  });
});

describe('eventDateTime', () => {
  it('sorts by the stored day and puts missing dates at the fallback', () => {
    const dates = ['2026-12-03T00:00:00.000Z', null, '2026-12-01T00:00:00.000Z', '2026-12-02'];
    const sorted = [...dates].sort((a, b) => eventDateTime(a) - eventDateTime(b));
    expect(sorted).toEqual([null, '2026-12-01T00:00:00.000Z', '2026-12-02', '2026-12-03T00:00:00.000Z']);
    expect(eventDateTime('nope', -1)).toBe(-1);
  });
});

/**
 * The event cards built `new Date(eventDate + 'T00:00:00')`, which is Invalid
 * Date for the API's full timestamps, so "Past date" and "(Tomorrow)" never
 * showed. eventDayStart gives local midnight on the event's own day.
 */
describe('eventDayStart', () => {
  it('lands on local midnight of the source day for timestamps and plain dates', () => {
    for (const value of ['2026-12-01T00:00:00.000Z', '2026-12-01']) {
      const d = eventDayStart(value);
      expect(format(d, 'yyyy-MM-dd HH:mm')).toBe('2026-12-01 00:00');
    }
  });

  it('is an Invalid Date when there is no usable date', () => {
    expect(Number.isNaN(eventDayStart(null).getTime())).toBe(true);
    expect(Number.isNaN(eventDayStart('').getTime())).toBe(true);
  });
});
