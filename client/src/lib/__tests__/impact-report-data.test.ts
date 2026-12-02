import {
  extractRegion,
  getImpactDateRange,
  isPlaceholderOrgName,
  isRowInRange,
  mergeEventsWithCollections,
  orgNamesMatch,
  type GroupCollectionEntry,
} from '../impact-report-data';

const ymd = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

describe('getImpactDateRange', () => {
  const dec2 = new Date(2026, 11, 2, 10, 0); // Wednesday

  it('this week is Sunday to Saturday, not 36 days', () => {
    const { start, end } = getImpactDateRange('this-week', dec2);
    expect(ymd(start)).toBe('2026-11-29');
    expect(ymd(end)).toBe('2026-12-05');
  });

  it('last week is the 7 days before this week', () => {
    const { start, end } = getImpactDateRange('last-week', dec2);
    expect(ymd(start)).toBe('2026-11-22');
    expect(ymd(end)).toBe('2026-11-28');
  });

  it('month, quarter and year ranges', () => {
    expect(ymd(getImpactDateRange('this-month', dec2).start)).toBe('2026-12-01');
    expect(ymd(getImpactDateRange('this-month', dec2).end)).toBe('2026-12-31');
    expect(ymd(getImpactDateRange('last-month', dec2).start)).toBe('2026-11-01');
    expect(ymd(getImpactDateRange('last-month', dec2).end)).toBe('2026-11-30');
    expect(ymd(getImpactDateRange('this-quarter', dec2).start)).toBe('2026-10-01');
    expect(ymd(getImpactDateRange('last-quarter', dec2).end)).toBe('2026-09-30');
  });

  it('handles weeks and quarters that cross a year boundary', () => {
    const jan2 = new Date(2027, 0, 2); // Saturday
    expect(ymd(getImpactDateRange('this-week', jan2).start)).toBe('2026-12-27');
    expect(ymd(getImpactDateRange('last-week', jan2).end)).toBe('2026-12-26');
    const lq = getImpactDateRange('last-quarter', jan2);
    expect(ymd(lq.start)).toBe('2026-10-01');
    expect(ymd(lq.end)).toBe('2026-12-31');
  });
});

describe('isRowInRange', () => {
  it('counts a UTC-midnight event date on its own calendar day (not the evening before)', () => {
    const nov = getImpactDateRange('last-month', new Date(2026, 11, 2));
    expect(isRowInRange({ reportDate: '2026-11-01T00:00:00.000Z' }, nov.start, nov.end)).toBe(true);
    expect(isRowInRange({ reportDate: '2026-12-01T00:00:00.000Z' }, nov.start, nov.end)).toBe(false);
    expect(isRowInRange({ reportDate: '2026-11-30' }, nov.start, nov.end)).toBe(true);
  });
});

describe('orgNamesMatch', () => {
  it('matches spelling variants of the same org', () => {
    expect(orgNamesMatch('Bennett Thrasher', 'Bennett Thrasher LLP')).toBe(true);
    expect(orgNamesMatch('Etz Chaim', 'Congregation Etz Chaim')).toBe(true);
    expect(orgNamesMatch('Cooper Holdings', 'cooper holdings, inc.')).toBe(true);
    expect(orgNamesMatch('Workday', 'Workday - Atlanta Office')).toBe(true);
  });

  it('does not match different orgs', () => {
    expect(orgNamesMatch('Workday', 'Cooper Holdings')).toBe(false);
    expect(orgNamesMatch('Emory', 'Emoryville Church')).toBe(false);
    expect(orgNamesMatch('ABC', 'ABC Company Atlanta')).toBe(false); // too short for a partial match
  });
});

const entry = (over: Partial<GroupCollectionEntry>): GroupCollectionEntry => ({
  id: `collection-${over.collectionId ?? 1}-0`,
  collectionId: 1,
  collectionDate: '2026-11-15',
  organizationName: 'Org',
  count: 0,
  ...over,
});

describe('mergeEventsWithCollections', () => {
  const bennett = {
    id: 10,
    organizationName: 'Bennett Thrasher',
    organizationCategory: 'corporate',
    status: 'completed',
    scheduledEventDate: '2026-11-13T00:00:00.000Z',
    estimatedSandwichCount: 3000,
  };

  it('counts an event once, using the collections-log count instead of the estimate', () => {
    const { rows, matchedByName } = mergeEventsWithCollections(
      [bennett],
      [entry({ collectionId: 5, organizationName: 'Bennett Thrasher LLP', count: 4800, collectionDate: '2026-11-15' })],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].sandwiches).toBe(4800);
    expect(rows[0].sandwichSource).toBe('collection');
    expect(rows[0].estimatedSandwiches).toBe(3000);
    expect(rows[0].collectionMatch).toBe('matched');
    expect(matchedByName).toHaveLength(1);
  });

  it('uses a stored event link even when the names differ', () => {
    const { rows } = mergeEventsWithCollections(
      [bennett],
      [entry({ organizationName: 'BT Atlanta', eventRequestId: 10, groupsInCollection: 1, count: 4700 })],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].sandwiches).toBe(4700);
    expect(rows[0].collectionMatch).toBe('linked');
  });

  it('adds up several collection entries for the same event', () => {
    const { rows, multipleEntries } = mergeEventsWithCollections(
      [bennett],
      [
        entry({ collectionId: 5, organizationName: 'Bennett Thrasher', count: 2000, collectionDate: '2026-11-13' }),
        entry({ collectionId: 6, organizationName: 'Bennett Thrasher', count: 1500, collectionDate: '2026-11-14' }),
      ],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].sandwiches).toBe(3500);
    expect(multipleEntries).toHaveLength(1);
  });

  it('keeps an event estimate when nothing was logged, and labels it as an estimate', () => {
    const { rows } = mergeEventsWithCollections([bennett], []);
    expect(rows[0].sandwiches).toBe(3000);
    expect(rows[0].sandwichSource).toBe('estimate');
  });

  it('keeps a collection as its own row when no event matches by name and date', () => {
    const olderWorkday = {
      id: 20,
      organizationName: 'Workday',
      organizationCategory: 'corporate',
      status: 'completed',
      scheduledEventDate: '2026-03-01T00:00:00.000Z',
      estimatedSandwichCount: 500,
    };
    const { rows } = mergeEventsWithCollections(
      [olderWorkday],
      [entry({ collectionId: 7, organizationName: 'Workday', count: 900, collectionDate: '2026-11-20' })],
    );
    expect(rows).toHaveLength(2);
    const standalone = rows.find((r) => r.isFromCollection)!;
    expect(standalone.sandwiches).toBe(900);
    // Category is taken from the org's event request
    expect(standalone.organizationCategory).toBe('corporate');
    // The March event keeps its own estimate
    expect(rows.find((r) => r.id === 20)!.sandwiches).toBe(500);
  });

  it('does not attach a collection to a cancelled event', () => {
    const cancelled = { ...bennett, status: 'cancelled' };
    const { rows } = mergeEventsWithCollections(
      [cancelled],
      [entry({ organizationName: 'Bennett Thrasher', count: 4800 })],
    );
    expect(rows.find((r) => r.isFromCollection)?.sandwiches).toBe(4800);
    expect(rows.find((r) => r.id === 10)?.sandwichSource).toBe('estimate');
  });

  it('a multi-group collection row only gives its event link to the group named like the event', () => {
    const cooper = {
      id: 30,
      organizationName: 'Cooper Holdings',
      status: 'completed',
      scheduledEventDate: '2026-11-18T00:00:00.000Z',
      estimatedSandwichCount: 1000,
    };
    const etz = {
      id: 31,
      organizationName: 'Congregation Etz Chaim',
      status: 'completed',
      scheduledEventDate: '2026-11-16T00:00:00.000Z',
      estimatedSandwichCount: 800,
    };
    const { rows } = mergeEventsWithCollections(
      [cooper, etz],
      [
        entry({ collectionId: 9, groupIndex: 0, eventRequestId: 30, groupsInCollection: 2, organizationName: 'Cooper Holdings', count: 1200, collectionDate: '2026-11-19' }),
        entry({ id: 'collection-9-1', collectionId: 9, groupIndex: 1, eventRequestId: 30, groupsInCollection: 2, organizationName: 'Etz Chaim', count: 950, collectionDate: '2026-11-19' }),
      ],
    );
    expect(rows).toHaveLength(2);
    expect(rows.find((r) => r.id === 30)!.sandwiches).toBe(1200);
    expect(rows.find((r) => r.id === 31)!.sandwiches).toBe(950);
  });

  it('flags entries linked to a deleted event and still reports them once', () => {
    const { rows, orphaned } = mergeEventsWithCollections(
      [],
      [entry({ eventRequestId: 999, organizationName: 'Gone Org', count: 300 })],
    );
    expect(orphaned).toHaveLength(1);
    expect(rows).toHaveLength(1);
    expect(rows[0].sandwiches).toBe(300);
  });

  it('never matches a test entry onto a real event, or a real entry onto a test event', () => {
    const testEvent = { ...bennett, id: 11, organizationName: 'Test Bennett Thrasher' };
    const { rows } = mergeEventsWithCollections(
      [bennett, testEvent],
      [
        entry({ collectionId: 5, organizationName: 'Test Bennett Thrasher', count: 99 }),
        entry({ collectionId: 6, organizationName: 'Bennett Thrasher', count: 4800 }),
      ],
    );
    expect(rows.find((r) => r.id === 10)!.sandwiches).toBe(4800);
    expect(rows.find((r) => r.id === 11)!.sandwichSource).toBe('estimate');
    expect(rows.find((r) => r.isFromCollection)!.organizationName).toBe('Test Bennett Thrasher');
  });

  it('keeps two same-day department events separate', () => {
    const sales = { ...bennett, id: 40, organizationName: 'Workday', department: 'Sales' };
    const hr = { ...bennett, id: 41, organizationName: 'Workday', department: 'HR' };
    const { rows } = mergeEventsWithCollections(
      [sales, hr],
      [
        entry({ collectionId: 5, organizationName: 'Workday', department: 'HR', count: 700 }),
        entry({ collectionId: 6, organizationName: 'Workday', department: 'Sales', count: 900 }),
      ],
    );
    expect(rows.find((r) => r.id === 40)!.sandwiches).toBe(900);
    expect(rows.find((r) => r.id === 41)!.sandwiches).toBe(700);
  });

  it('spreads department-less entries across same-day events instead of piling onto one', () => {
    const a = { ...bennett, id: 50, organizationName: 'Workday', department: 'Sales' };
    const b = { ...bennett, id: 51, organizationName: 'Workday', department: 'HR' };
    const { rows } = mergeEventsWithCollections(
      [a, b],
      [
        entry({ collectionId: 5, organizationName: 'Workday', count: 700 }),
        entry({ collectionId: 6, organizationName: 'Workday', count: 900 }),
      ],
    );
    expect(rows.filter((r) => r.sandwichSource === 'collection')).toHaveLength(2);
  });

  it('a multi-group link is not inherited by a different department', () => {
    const sales = { ...bennett, id: 60, organizationName: 'Workday', department: 'Sales' };
    const { rows } = mergeEventsWithCollections(
      [sales],
      [
        entry({ collectionId: 9, eventRequestId: 60, groupsInCollection: 2, organizationName: 'Workday', department: 'Sales', count: 500, collectionDate: '2026-11-13' }),
        entry({ id: 'collection-9-1', collectionId: 9, groupIndex: 1, eventRequestId: 60, groupsInCollection: 2, organizationName: 'Workday', department: 'HR', count: 400, collectionDate: '2026-11-13' }),
      ],
    );
    expect(rows.find((r) => r.id === 60)!.sandwiches).toBe(500);
    expect(rows.find((r) => r.isFromCollection)!.sandwiches).toBe(400);
  });

  it('stored links are applied before name matching, whatever order entries arrive in', () => {
    const first = { ...bennett, id: 70, organizationName: 'Workday', estimatedSandwichCount: 400 };
    const second = { ...bennett, id: 71, organizationName: 'Workday', estimatedSandwichCount: 500 };
    const unlinked = entry({ collectionId: 5, organizationName: 'Workday', count: 700 });
    const linked = entry({ collectionId: 6, organizationName: 'Workday', eventRequestId: 70, groupsInCollection: 1, count: 900 });
    for (const order of [[unlinked, linked], [linked, unlinked]]) {
      const { rows } = mergeEventsWithCollections([first, second], order);
      expect(rows.find((r) => r.id === 70)!.sandwiches).toBe(900);
      expect(rows.find((r) => r.id === 71)!.sandwiches).toBe(700);
      expect(rows.reduce((sum, r) => sum + r.sandwiches, 0)).toBe(1600);
    }
  });

  it('ignores a stored link to a test event so the real collection still counts', () => {
    const testEvent = { ...bennett, id: 80, organizationName: 'Test Workday' };
    const real = { ...bennett, id: 81, organizationName: 'Workday' };
    const { rows } = mergeEventsWithCollections(
      [testEvent, real],
      [entry({ organizationName: 'Workday', eventRequestId: 80, groupsInCollection: 1, count: 900 })],
    );
    expect(rows.find((r) => r.id === 81)!.sandwiches).toBe(900);
    expect(rows.find((r) => r.id === 80)!.sandwichSource).toBe('estimate');
  });

  it('matching does not depend on entry order (Nov 13/15 events, Nov 13/14 entries)', () => {
    const nov13 = { ...bennett, id: 90, organizationName: 'Workday', scheduledEventDate: '2026-11-13T00:00:00.000Z', estimatedSandwichCount: 400 };
    const nov15 = { ...bennett, id: 91, organizationName: 'Workday', scheduledEventDate: '2026-11-15T00:00:00.000Z', estimatedSandwichCount: 500 };
    const e14 = entry({ collectionId: 5, organizationName: 'Workday', count: 700, collectionDate: '2026-11-14' });
    const e13 = entry({ collectionId: 6, organizationName: 'Workday', count: 900, collectionDate: '2026-11-13' });
    for (const order of [[e14, e13], [e13, e14]]) {
      for (const evs of [[nov13, nov15], [nov15, nov13]]) {
        const { rows } = mergeEventsWithCollections(evs, order);
        expect(rows.find((r) => r.id === 90)!.sandwiches).toBe(900);
        expect(rows.find((r) => r.id === 91)!.sandwiches).toBe(700);
      }
    }
  });

  it('a department-specific entry gets its department first, whatever the order', () => {
    const sales = { ...bennett, id: 92, organizationName: 'Workday', department: 'Sales' };
    const hr = { ...bennett, id: 93, organizationName: 'Workday', department: 'HR' };
    const loose = entry({ collectionId: 5, organizationName: 'Workday', count: 700 });
    const forHr = entry({ collectionId: 6, organizationName: 'Workday', department: 'HR', count: 900 });
    for (const order of [[loose, forHr], [forHr, loose]]) {
      const { rows } = mergeEventsWithCollections([sales, hr], order);
      expect(rows.find((r) => r.id === 93)!.sandwiches).toBe(900);
      expect(rows.find((r) => r.id === 92)!.sandwiches).toBe(700);
    }
  });

  it('treats "Sales" and "Sales Operations" as different departments', () => {
    const sales = { ...bennett, id: 94, organizationName: 'Workday', department: 'Sales' };
    const ops = { ...bennett, id: 95, organizationName: 'Workday', department: 'Sales Operations', estimatedSandwichCount: 400 };
    const { rows } = mergeEventsWithCollections(
      [sales, ops],
      [
        entry({ collectionId: 9, eventRequestId: 94, groupsInCollection: 2, organizationName: 'Workday', department: 'Sales', count: 500 }),
        entry({ id: 'collection-9-1', collectionId: 9, groupIndex: 1, eventRequestId: 94, groupsInCollection: 2, organizationName: 'Workday', department: 'Sales Operations', count: 400 }),
      ],
    );
    expect(rows.find((r) => r.id === 94)!.sandwiches).toBe(500);
    expect(rows.find((r) => r.id === 95)!.sandwiches).toBe(400);
    expect(rows.find((r) => r.id === 95)!.sandwichSource).toBe('collection');
  });

  it('prefers an exact organization name over a partial one, whatever the event order', () => {
    const emory = { ...bennett, id: 96, organizationName: 'Emory', estimatedSandwichCount: 300 };
    const hospital = { ...bennett, id: 97, organizationName: 'Emory University Hospital', estimatedSandwichCount: 1000 };
    for (const evs of [[emory, hospital], [hospital, emory]]) {
      const { rows } = mergeEventsWithCollections(evs, [entry({ organizationName: 'Emory University Hospital', count: 900 })]);
      expect(rows.find((r) => r.id === 97)!.sandwiches).toBe(900);
      expect(rows.reduce((sum, r) => sum + r.sandwiches, 0)).toBe(1200);
    }
  });

  it('keeps event sandwich types for events with no logged count', () => {
    const typed = { ...bennett, actualSandwichTypes: [{ type: 'pbj', quantity: 2000 }] };
    const { rows } = mergeEventsWithCollections([typed], []);
    expect(rows[0].sandwichSource).toBe('estimate');
    expect(rows[0].sandwichTypes.pbj).toBe(2000);
  });

  it("keeps the event's own types when the collection entry has a count only", () => {
    const withTypes = { ...bennett, actualSandwichTypes: [{ type: 'turkey', quantity: 4800 }] };
    const { rows } = mergeEventsWithCollections(
      [withTypes],
      [entry({ organizationName: 'Bennett Thrasher', count: 4800 })],
    );
    expect(rows[0].sandwichTypes.turkey).toBe(4800);
  });

  it('collects sandwich types from collection entries', () => {
    const { rows } = mergeEventsWithCollections(
      [bennett],
      [entry({ organizationName: 'Bennett Thrasher', count: 4800, deli: 3000, pbj: 1800 })],
    );
    expect(rows[0].sandwichTypes).toEqual({ deli: 3000, turkey: 0, ham: 0, pbj: 1800, generic: 0 });
  });
});

describe('extractRegion', () => {
  it.each([
    ['123 Main St, Atlanta, GA 30301', 'Atlanta'],
    ['123 Main St, Atlanta GA 30301', 'Atlanta'],
    ['1 Peachtree St NE, Atlanta, Georgia 30303, USA', 'Atlanta'],
    ['Emory University, 201 Dowman Dr, Atlanta, GA 30322', 'Atlanta'],
    ['Sandy Springs, GA', 'Sandy Springs'],
    ['decatur', 'Decatur'],
    ['123 Peachtree St', 'Unknown'],
    ['', 'Unknown'],
    [null, 'Unknown'],
  ])('%s → %s', (address, region) => {
    expect(extractRegion(address as any)).toBe(region);
  });
});

describe('isPlaceholderOrgName', () => {
  it.each(['Test', 'test event', 'TEST - Katie', 'asdf', 'TBD', 'Sample', 'Placeholder Org', 'n/a'])('%s is a placeholder', (n) => {
    expect(isPlaceholderOrgName(n)).toBe(true);
  });
  it.each(['Contest Hall', 'Testament Church', 'Any Lab Test Now', 'Bennett Thrasher', 'Etz Chaim', '', null])('%s is real', (n) => {
    expect(isPlaceholderOrgName(n as any)).toBe(false);
  });
});
