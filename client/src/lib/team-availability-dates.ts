import { format } from 'date-fns';
import { parseEventDate } from './date-utils';

/**
 * Date handling for the Team Availability page (calendar + list views).
 *
 * scheduledEventDate is a date-only value stored as a `timestamp`, so the API
 * sends it as UTC midnight ("2026-12-02T00:00:00.000Z"). `new Date()` on that
 * string lands on Dec 1 at 7pm in Eastern, which is how Team Availability
 * ended up showing events a day earlier than Event Requests and Driver
 * Planning. Everything here goes through `parseEventDate()`, the shared fix
 * the rest of the event screens already use.
 */

/** The calendar day (YYYY-MM-DD) an event belongs to, or null if it has no date. */
export function eventDateKey(value: string | Date | null | undefined): string | null {
  const date = parseEventDate(value);
  return date ? format(date, 'yyyy-MM-dd') : null;
}

/** The key for a calendar column, matching `eventDateKey()` for the same day. */
export function calendarDayKey(day: Date): string {
  return format(day, 'yyyy-MM-dd');
}

/** Group events by their calendar day, each day sorted by date. */
export function groupEventsByDate<T extends { scheduledEventDate: string | Date | null }>(
  events: T[]
): Record<string, T[]> {
  const grouped: Record<string, T[]> = {};
  for (const event of events) {
    const key = eventDateKey(event.scheduledEventDate);
    if (!key) continue;
    (grouped[key] ||= []).push(event);
  }
  return grouped;
}

/** Heading for a day in the list view, e.g. "Wednesday, December 2, 2026". */
export function formatDateKeyHeading(dateKey: string): string {
  const date = parseEventDate(dateKey);
  return date ? format(date, 'EEEE, MMMM d, yyyy') : dateKey;
}
