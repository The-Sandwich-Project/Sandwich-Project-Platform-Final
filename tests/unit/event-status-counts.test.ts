import { EVENT_STATUSES } from '../../shared/event-status-workflow';
import {
  computeEventStatusCounts,
  isRecognizedEventStatus,
  needsStatusReview,
  STATUS_TAB_STATUSES,
  statusTabCount,
  sumOfStatusTabs,
  type StatusTab,
} from '../../shared/event-status-counts';
import { buildEventRequestsListFilterParams } from '../../client/src/components/event-requests/lib/eventRequestsListQuery';

const ev = (status: string | null) => ({ status });

/** One event of every current status, as the tabs see them. */
const everyStatus = EVENT_STATUSES.map((s) => ev(s));

describe('computeEventStatusCounts: tabs reconcile to All', () => {
  it('counts every current status and adds up to All', () => {
    const events = [...everyStatus, ev('new'), ev('scheduled'), ev('completed')];
    const counts = computeEventStatusCounts(events);
    expect(counts.all).toBe(events.length);
    expect(counts.needs_review).toBe(0);
    expect(sumOfStatusTabs(counts)).toBe(counts.all);
  });

  it('puts retired, blank and unrecognized statuses in needs_review so the sum still equals All', () => {
    // 1,805 recognized + 3 legacy = 1,808 (the reported discrepancy, scaled down)
    const legacy = [ev('contact_completed'), ev(''), ev('postponed'), ev('Scheduled '), ev(null), ev('contacted')];
    const events = [...everyStatus, ...legacy];
    const counts = computeEventStatusCounts(events);

    expect(counts.all).toBe(events.length);
    expect(counts.needs_review).toBe(legacy.length);
    expect(sumOfStatusTabs(counts)).toBe(counts.all);

    // Without needs_review the tabs fall short by exactly the legacy rows:
    // the bug this replaces.
    expect(sumOfStatusTabs(counts) - counts.needs_review).toBe(counts.all - legacy.length);
  });

  it('keeps retired "rescheduled" in the Scheduled tab (the tab lists it) rather than needs_review', () => {
    const counts = computeEventStatusCounts([ev('scheduled'), ev('rescheduled')]);
    expect(statusTabCount(counts, 'scheduled')).toBe(2);
    expect(counts.needs_review).toBe(0);
    expect(sumOfStatusTabs(counts)).toBe(counts.all);
  });

  it('Declined/Cancelled tab counts both statuses', () => {
    const counts = computeEventStatusCounts([ev('declined'), ev('cancelled')]);
    expect(statusTabCount(counts, 'declined')).toBe(2);
  });

  it('handles an empty list', () => {
    const counts = computeEventStatusCounts([]);
    expect(counts.all).toBe(0);
    expect(sumOfStatusTabs(counts)).toBe(0);
  });

  it('is exact: case and whitespace variants are not silently counted', () => {
    expect(isRecognizedEventStatus('scheduled')).toBe(true);
    expect(isRecognizedEventStatus('Scheduled')).toBe(false);
    expect(isRecognizedEventStatus(' new')).toBe(false);
    expect(needsStatusReview(undefined)).toBe(true);
    // Object.prototype keys aren't statuses.
    expect(needsStatusReview('constructor')).toBe(true);
  });
});

describe('status tabs cover every status exactly once', () => {
  it('every EVENT_STATUSES value belongs to exactly one tab', () => {
    const seen = new Map<string, number>();
    for (const statuses of Object.values(STATUS_TAB_STATUSES)) {
      for (const s of statuses) seen.set(s, (seen.get(s) ?? 0) + 1);
    }
    for (const s of EVENT_STATUSES) expect([s, seen.get(s)]).toEqual([s, 1]);
    expect([...seen.keys()].sort()).toEqual([...EVENT_STATUSES].sort());
  });

  it('each tab count uses the same statuses its list query fetches', () => {
    for (const tab of Object.keys(STATUS_TAB_STATUSES) as StatusTab[]) {
      const params = buildEventRequestsListFilterParams(tab, null);
      const listed = (params.status ?? '').split(',').filter(Boolean).sort();
      expect([tab, listed]).toEqual([tab, [...STATUS_TAB_STATUSES[tab]].sort()]);
    }
  });

  it('the All tab fetches every status and Needs review fetches the needs_review set', () => {
    expect(buildEventRequestsListFilterParams('all', null)).toEqual({});
    expect(buildEventRequestsListFilterParams('needs_review', null)).toEqual({ status: 'needs_review' });
  });
});

describe('events in Needs Review can be corrected', () => {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { isValidTransition, allowedNextStatuses, RETIRED_STATUSES } = require('../../shared/event-status-workflow');

  it.each([['contact_completed'], [''], ['postponed'], ['Scheduled '], ['constructor']])(
    'allows a move from %p to any current status, never a retired one',
    (from) => {
      for (const to of EVENT_STATUSES) {
        expect([to, isValidTransition(from, to)]).toEqual([to, !RETIRED_STATUSES.includes(to)]);
      }
      expect(allowedNextStatuses(from)).not.toContain('rescheduled');
    },
  );

  it('keeps the normal rules for current statuses', () => {
    expect(isValidTransition('new', 'in_process')).toBe(true);
    expect(isValidTransition('scheduled', 'rescheduled')).toBe(false);
    expect(allowedNextStatuses('new')).not.toContain('new');
  });
});
