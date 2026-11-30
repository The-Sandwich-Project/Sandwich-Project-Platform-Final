/**
 * Event Requests tab counts, computed from ONE set of events so the status
 * tabs always add up to "All".
 *
 * Before this, the status-counts endpoint counted `all` as every row but only
 * incremented a tab for statuses it knew about, so a row with a removed,
 * blank or misspelled status (e.g. 'contact_completed', '' or 'Scheduled')
 * was in All and in no tab. Now every such row lands in `needs_review`, which
 * the page shows as its own "Needs review" tab, and
 *
 *   all === sum of the status tabs + needs_review
 *
 * always holds (see tests/unit/event-status-counts.test.ts).
 */
import { EVENT_STATUSES, type EventStatus } from './event-status-workflow';

/** True for a value the app can file under a status tab (exact match). */
export function isRecognizedEventStatus(status: unknown): status is EventStatus {
  return typeof status === 'string' && (EVENT_STATUSES as readonly string[]).includes(status);
}

/** True when a row's status is blank, removed or unrecognized. */
export function needsStatusReview(status: unknown): boolean {
  return !isRecognizedEventStatus(status);
}

/**
 * Which statuses each status tab lists. Must match the tab list queries in
 * client/src/components/event-requests/lib/eventRequestsListQuery.ts
 * (Scheduled also lists retired 'rescheduled'; Declined/Cancelled is one tab).
 * Every EVENT_STATUSES value is in exactly one tab (unit-tested).
 */
export const STATUS_TAB_STATUSES = {
  new: ['new'],
  in_process: ['in_process'],
  standby: ['standby'],
  scheduled: ['scheduled', 'rescheduled'],
  completed: ['completed'],
  declined: ['declined', 'cancelled'],
  stalled: ['stalled'],
  non_event: ['non_event'],
} as const satisfies Record<string, readonly EventStatus[]>;

export type StatusTab = keyof typeof STATUS_TAB_STATUSES;
export const NEEDS_REVIEW_TAB = 'needs_review' as const;

export type EventStatusCounts = Record<EventStatus, number> & {
  all: number;
  /** Rows whose status is blank, removed or unrecognized. */
  needs_review: number;
};

export function computeEventStatusCounts(
  events: ReadonlyArray<{ status?: string | null }>,
): EventStatusCounts {
  const counts = { all: events.length, needs_review: 0 } as EventStatusCounts;
  for (const s of EVENT_STATUSES) counts[s] = 0;
  for (const event of events) {
    if (isRecognizedEventStatus(event.status)) counts[event.status]++;
    else counts.needs_review++;
  }
  return counts;
}

/** Count shown on a status tab. */
export function statusTabCount(counts: EventStatusCounts, tab: StatusTab): number {
  return STATUS_TAB_STATUSES[tab].reduce((sum, s) => sum + (counts[s] ?? 0), 0);
}

/** Sum of every status tab plus Needs review; equals counts.all. */
export function sumOfStatusTabs(counts: EventStatusCounts): number {
  return (Object.keys(STATUS_TAB_STATUSES) as StatusTab[]).reduce(
    (sum, tab) => sum + statusTabCount(counts, tab),
    counts.needs_review ?? 0,
  );
}
