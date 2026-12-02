/**
 * Quiet hours for the AUTOMATIC 30-minute Google Sheets sync. Between
 * startHour and endHour (local time in timeZone) the scheduled sync is
 * skipped, so the database can go idle overnight. Change the window here.
 * Used by server/background-sync-service.ts.
 *
 * - Manual syncs ("Sync now" / POST /api/event-requests/sync/from-sheets)
 *   don't go through this service's timer, so they still work at any hour.
 * - Every sync reads the whole sheet, so the first scheduled run after
 *   endHour (between 6:00 and 6:29 with a 30-minute interval) imports
 *   anything submitted overnight.
 * - Hours are computed in timeZone with Intl, so daylight saving is handled.
 *   A window that crosses midnight (startHour > endHour) is supported.
 */
export const SHEET_SYNC_QUIET_HOURS = {
  startHour: 23, // 11:00 PM
  endHour: 6, // 6:00 AM
  timeZone: 'America/New_York',
} as const;

export interface QuietHoursWindow {
  startHour: number;
  endHour: number;
  timeZone: string;
}

/** Length of the quiet-hours window in milliseconds. */
export function quietHoursDurationMs(window: QuietHoursWindow = SHEET_SYNC_QUIET_HOURS): number {
  return (((window.endHour - window.startHour) % 24 + 24) % 24) * 60 * 60 * 1000;
}

/** True when `date` falls inside the quiet-hours window. */
export function isInSheetSyncQuietHours(
  date: Date = new Date(),
  window: QuietHoursWindow = SHEET_SYNC_QUIET_HOURS,
): boolean {
  if (window.startHour === window.endHour) return false;
  const hourPart = new Intl.DateTimeFormat('en-US', {
    timeZone: window.timeZone,
    hour: 'numeric',
    hourCycle: 'h23',
  })
    .formatToParts(date)
    .find((part) => part.type === 'hour');
  const hour = Number(hourPart?.value) % 24;
  return window.startHour < window.endHour
    ? hour >= window.startHour && hour < window.endHour
    : hour >= window.startHour || hour < window.endHour;
}
