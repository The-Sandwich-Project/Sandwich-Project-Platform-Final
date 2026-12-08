import { computeGroupEventMetrics, yearPeriod } from '../../shared/group-event-metrics';

const ev = (id: number, organizationName: string, day: string, extra: Record<string, unknown> = {}) => ({
  id,
  organizationName,
  status: 'completed',
  scheduledEventDate: `${day}T00:00:00.000Z`,
  ...extra,
});

const col = (id: number, collectionDate: string, groups: { name: string; count: number }[], extra: Record<string, unknown> = {}) => ({
  id,
  collectionDate,
  hostName: 'Groups',
  groupCollections: groups,
  eventRequestId: null,
  ...extra,
});

describe('yearPeriod', () => {
  it('builds calendar and fiscal (July–June) ranges', () => {
    expect(yearPeriod(2026, 'calendar')).toEqual({ startDay: '2026-01-01', endDayExclusive: '2027-01-01' });
    expect(yearPeriod(2026, 'fiscal')).toEqual({ startDay: '2026-07-01', endDayExclusive: '2027-07-01' });
  });
});

describe('computeGroupEventMetrics', () => {
  it('counts an event and its unlinked collection once, with the actual count', () => {
    const m = computeGroupEventMetrics(
      [ev(1, 'Bennett Thrasher LLP', '2026-11-10', { estimatedSandwichCount: 3000 })],
      [col(10, '2026-11-10', [{ name: 'Bennett Thrasher', count: 4800 }])],
      null,
    );
    expect(m).toMatchObject({ totalEvents: 1, totalSandwiches: 4800, uniqueOrganizations: 1, avgSandwichesPerEvent: 4800 });
    expect(m.eventsWithCollectionCount).toBe(1);
    expect(m.collectionOnlyEvents).toBe(0);
  });

  it('uses the link, and counts unpaired groups as their own events in the average', () => {
    const m = computeGroupEventMetrics(
      [
        ev(1, 'Linked Church', '2026-03-01', { estimatedSandwichCount: 900 }),
        ev(2, 'No Collection School', '2026-03-05', { estimatedSandwichCount: 500 }),
      ],
      [
        col(10, '2026-03-01', [{ name: 'Something else', count: 700 }], { eventRequestId: 1 }),
        col(11, '2026-03-20', [{ name: 'Walk-in A', count: 200 }, { name: 'Walk-in B', count: 100 }]),
      ],
      null,
    );
    // 700 (linked actual) + 500 (estimate) + 200 + 100
    expect(m.totalSandwiches).toBe(1500);
    expect(m.totalEvents).toBe(4);
    expect(m.avgSandwichesPerEvent).toBe(375);
    expect(m.uniqueOrganizations).toBe(4);
  });

  it('leaves out non-completed events with no collection, but keeps one whose drop-off is logged', () => {
    const m = computeGroupEventMetrics(
      [
        ev(1, 'Upcoming', '2026-12-20', { status: 'scheduled', estimatedSandwichCount: 400 }),
        ev(2, 'Happened', '2026-11-02', { status: 'scheduled', estimatedSandwichCount: 400 }),
        ev(3, 'Called off', '2026-11-03', { status: 'cancelled', estimatedSandwichCount: 400 }),
      ],
      [col(10, '2026-11-02', [{ name: 'Happened', count: 350 }])],
      null,
    );
    expect(m).toMatchObject({ totalEvents: 1, totalSandwiches: 350 });
  });

  it('filters events by their date and unpaired groups by collection date', () => {
    const m = computeGroupEventMetrics(
      [ev(1, 'June Event', '2026-06-30', { estimatedSandwichCount: 100 }), ev(2, 'July Event', '2026-07-01', { estimatedSandwichCount: 200 })],
      [col(10, '2026-06-15', [{ name: 'Walk-in', count: 50 }]), col(11, '2026-07-15', [{ name: 'Walk-in', count: 70 }])],
      yearPeriod(2026, 'fiscal'),
    );
    expect(m).toMatchObject({ totalEvents: 2, totalSandwiches: 270 });
  });

  it('keeps a collection linked to a cancelled request as its own event', () => {
    const m = computeGroupEventMetrics(
      [ev(1, 'Called off', '2026-11-03', { status: 'cancelled', estimatedSandwichCount: 400 })],
      [col(10, '2026-11-03', [{ name: 'Called off', count: 250 }], { eventRequestId: 1 })],
      null,
    );
    expect(m).toMatchObject({ totalEvents: 1, totalSandwiches: 250, collectionOnlyEvents: 1, eventRequestEvents: 0 });
  });
});
