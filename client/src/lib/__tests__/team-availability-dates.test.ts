// jest.config.client.js runs this in America/New_York, where the bug showed.

import { addDays, format } from 'date-fns';
import {
  calendarDayKey,
  eventDateKey,
  formatDateKeyHeading,
  groupEventsByDate,
} from '../team-availability-dates';

/**
 * Team Availability showed scheduled events one day early (Girl Scout Troop
 * 25211 on Dec 1 instead of Dec 2) because it ran the API's UTC-midnight
 * date through `new Date()`. Both views must land on the source record's day.
 */
describe('Team Availability event dates', () => {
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

  it('calendar view: each event appears in its own day column', () => {
    const grouped = groupEventsByDate(events);
    const sunday = new Date(2026, 10, 29); // week of Nov 29, 2026, local
    const columns = Array.from({ length: 7 }, (_, i) => addDays(sunday, i));
    const byColumn = Object.fromEntries(
      columns.map((day) => [
        format(day, 'EEE MMM d'),
        (grouped[calendarDayKey(day)] || []).map((e) => e.organizationName),
      ])
    );

    expect(byColumn['Tue Dec 1']).toEqual([]);
    expect(byColumn['Wed Dec 2']).toEqual(['Girl Scout Troop 25211']);
    expect(byColumn['Thu Dec 3']).toEqual(['Olin']);
    expect(byColumn['Fri Dec 4']).toEqual(['Any Lab Test Now']);
  });

  it('list view: day headings match the source date', () => {
    const grouped = groupEventsByDate(events);
    const headings = Object.keys(grouped)
      .sort()
      .map((key) => [formatDateKeyHeading(key), grouped[key].map((e) => e.organizationName)]);

    expect(headings).toEqual([
      ['Wednesday, December 2, 2026', ['Girl Scout Troop 25211']],
      ['Thursday, December 3, 2026', ['Olin']],
      ['Friday, December 4, 2026', ['Any Lab Test Now']],
    ]);
  });
});
