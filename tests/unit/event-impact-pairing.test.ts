import {
  NAME_DATE_WINDOW_DAYS,
  normalizeOrgNameForMatch,
  pairEventsWithCollections,
  restrictPairingToPeriod,
  toDayKey,
  toImpactCollection,
  type ImpactCollection,
} from '../../shared/event-impact-pairing';

const ev = (id: number, organizationName: string, day: string, extra: Record<string, unknown> = {}) => ({
  id,
  organizationName,
  status: 'completed',
  scheduledEventDate: `${day}T00:00:00.000Z`,
  ...extra,
});

const col = (
  collectionId: number,
  collectionDate: string,
  groups: { name: string; count: number }[],
  eventRequestId: number | null = null,
): ImpactCollection => ({ collectionId, collectionDate, eventRequestId, hostName: 'Groups', groups });

describe('normalizeOrgNameForMatch', () => {
  it('ignores case, punctuation, "The", "&" and legal suffixes', () => {
    expect(normalizeOrgNameForMatch('Bennett Thrasher LLP')).toBe('bennett thrasher');
    expect(normalizeOrgNameForMatch('bennett thrasher')).toBe('bennett thrasher');
    expect(normalizeOrgNameForMatch('The Home Depot, Inc.')).toBe('home depot');
    expect(normalizeOrgNameForMatch('Smith & Co')).toBe('smith and');
  });

  it('does not reduce different organizations to the same name', () => {
    expect(normalizeOrgNameForMatch('Emory')).not.toBe(normalizeOrgNameForMatch('Emory Healthcare'));
  });
});

describe('toDayKey', () => {
  it('reads the stored day of a UTC-midnight timestamp, not the Eastern evening before', () => {
    expect(toDayKey('2026-11-10T00:00:00.000Z')).toBe('2026-11-10');
    expect(toDayKey(new Date('2026-11-10T00:00:00.000Z'))).toBe('2026-11-10');
    expect(toDayKey('2026-11-10')).toBe('2026-11-10');
    expect(toDayKey('11/10/2026')).toBe('2026-11-10');
    expect(toDayKey(null)).toBeNull();
  });
});

describe('pairEventsWithCollections', () => {
  it('collapses an unlinked collection into its event (Bennett Thrasher, Nov 10)', () => {
    const events = [ev(1, 'Bennett Thrasher LLP', '2026-11-10', { estimatedSandwichCount: 3000 })];
    const result = pairEventsWithCollections(events, [col(10, '2026-11-10', [{ name: 'Bennett Thrasher', count: 4800 }])]);

    expect(result.matchesByEventId.get(1)).toEqual({
      eventRequestId: 1,
      matchedBy: 'name_date',
      actualCount: 4800,
      collectionIds: [10],
      groups: [{ name: 'Bennett Thrasher', count: 4800 }],
    });
    expect(result.standalone).toHaveLength(0);
  });

  it('reports the paired groups, with their sandwich types, on the match', () => {
    const events = [ev(1, 'Workday', '2026-11-12')];
    const raw = { id: 11, collectionDate: '2026-11-12', eventRequestId: null, hostName: 'Groups',
      groupCollections: [{ name: 'Workday', count: 900, deli: 600, pbj: 300 }, { name: 'Other Org', count: 100 }] };
    const result = pairEventsWithCollections(events, [toImpactCollection(raw)]);
    expect(result.matchesByEventId.get(1)?.groups).toEqual([{ name: 'Workday', count: 900, deli: 600, pbj: 300 }]);
    expect(result.standalone[0].groups).toEqual([{ name: 'Other Org', count: 100 }]);
  });

  it('uses the link first and sums several linked collections (with a duplicate warning)', () => {
    const events = [ev(64, 'Some Church', '2026-11-03')];
    const result = pairEventsWithCollections(events, [
      col(3463, '2026-11-03', [{ name: 'Some Church', count: 400 }], 64),
      col(3465, '2026-11-04', [{ name: 'Different label', count: 100 }], 64),
    ]);

    expect(result.matchesByEventId.get(64)).toMatchObject({ matchedBy: 'link', actualCount: 500, collectionIds: [3463, 3465] });
    expect(result.duplicateCollections).toHaveLength(1);
    expect(result.duplicateCollections[0].eventRequestId).toBe(64);
    expect(result.standalone).toHaveLength(0);
  });

  it('never name-matches into an event that already has a linked collection', () => {
    const events = [ev(5, 'Acme', '2026-11-05')];
    const result = pairEventsWithCollections(events, [
      col(1, '2026-11-05', [{ name: 'Acme', count: 300 }], 5),
      col(2, '2026-11-05', [{ name: 'Acme', count: 300 }]),
    ]);
    expect(result.matchesByEventId.get(5)).toMatchObject({ matchedBy: 'link', actualCount: 300 });
    expect(result.standalone.map((s) => s.collection.collectionId)).toEqual([2]);
  });

  it('keeps collections that match nothing as their own rows', () => {
    const events = [ev(1, 'Acme', '2026-11-05')];
    const result = pairEventsWithCollections(events, [
      col(1, '2026-11-13', [{ name: 'Acme', count: 300 }]), // 8 days later: outside the window
      col(2, '2026-11-05', [{ name: 'Acme Foundation', count: 200 }]), // different name
    ]);
    expect(result.matchesByEventId.size).toBe(0);
    expect(result.standalone.map((s) => s.count)).toEqual([300, 200]);
  });

  it('leaves it unpaired when two event requests fit the same name and day', () => {
    const events = [ev(1, 'Acme', '2026-11-05'), ev(2, 'ACME', '2026-11-05')];
    const result = pairEventsWithCollections(events, [col(1, '2026-11-05', [{ name: 'Acme', count: 300 }])]);
    expect(result.matchesByEventId.size).toBe(0);
    expect(result.standalone).toHaveLength(1);
  });

  it('does not pair into cancelled, declined or non-event requests', () => {
    const events = [ev(1, 'Acme', '2026-11-05', { status: 'cancelled' })];
    const result = pairEventsWithCollections(events, [col(1, '2026-11-05', [{ name: 'Acme', count: 300 }])]);
    expect(result.matchesByEventId.size).toBe(0);
    expect(result.standalone).toHaveLength(1);
  });

  it('peels a matched group off a multi-group collection and keeps the rest', () => {
    const events = [ev(1, 'Acme', '2026-11-05')];
    const result = pairEventsWithCollections(events, [
      col(7, '2026-11-05', [{ name: 'Scout Troop 12', count: 150 }, { name: 'Acme', count: 600 }]),
    ]);
    expect(result.matchesByEventId.get(1)?.actualCount).toBe(600);
    expect(result.standalone).toHaveLength(1);
    expect(result.standalone[0]).toMatchObject({ count: 150, groups: [{ name: 'Scout Troop 12', count: 150 }] });
  });

  it('flags a name+date event that two unlinked collections both claim, and sums them', () => {
    const events = [ev(1, 'Acme', '2026-11-05')];
    const result = pairEventsWithCollections(events, [
      col(1, '2026-11-05', [{ name: 'Acme', count: 300 }]),
      col(2, '2026-11-05', [{ name: 'Acme', count: 300 }]),
    ]);
    expect(result.matchesByEventId.get(1)).toMatchObject({ matchedBy: 'name_date', actualCount: 600 });
    expect(result.duplicateCollections).toEqual([
      expect.objectContaining({ eventRequestId: 1, matchedBy: 'name_date' }),
    ]);
  });

  it('keeps collections linked to a missing event request as orphaned rows', () => {
    const result = pairEventsWithCollections([], [col(9, '2026-11-05', [{ name: 'Acme', count: 250 }], 999)]);
    expect(result.orphanedCollections).toHaveLength(1);
    expect(result.standalone[0]).toMatchObject({ count: 250, orphanedEventRequestId: 999 });
  });

  it('one count per event: total = actual when paired, estimate otherwise, never both', () => {
    const events = [
      ev(1, 'Bennett Thrasher LLP', '2026-11-10', { estimatedSandwichCount: 3000 }),
      ev(2, 'Unpaired School', '2026-11-12', { estimatedSandwichCount: 500 }),
    ];
    const collections = [
      col(10, '2026-11-10', [{ name: 'Bennett Thrasher', count: 4800 }]),
      col(11, '2026-11-14', [{ name: 'Walk-in Group', count: 200 }]),
    ];
    const result = pairEventsWithCollections(events, collections);
    const total =
      events.reduce((sum, e) => sum + (result.matchesByEventId.get(e.id)?.actualCount ?? e.estimatedSandwichCount), 0) +
      result.standalone.reduce((sum, s) => sum + s.count, 0);
    expect(total).toBe(4800 + 500 + 200);
    expect(events.length + result.standalone.length).toBe(3);
  });
});

describe('pairEventsWithCollections: date window', () => {
  it('pairs a drop-off logged a few days after the event', () => {
    const events = [ev(1, 'Etz Chaim', '2026-11-08', { estimatedSandwichCount: 1000 })];
    const result = pairEventsWithCollections(events, [col(20, '2026-11-11', [{ name: 'Etz Chaim', count: 1200 }])]);
    expect(result.matchesByEventId.get(1)).toEqual({
      eventRequestId: 1,
      matchedBy: 'name_near_date',
      actualCount: 1200,
      collectionIds: [20],
      groups: [{ name: 'Etz Chaim', count: 1200 }],
    });
    expect(result.standalone).toHaveLength(0);
  });

  it(`pairs up to ${NAME_DATE_WINDOW_DAYS} days either side, not beyond`, () => {
    const events = [ev(1, 'Acme', '2026-11-10'), ev(2, 'Beta', '2026-11-10'), ev(3, 'Gamma', '2026-11-10')];
    const result = pairEventsWithCollections(events, [
      col(1, '2026-11-17', [{ name: 'Acme', count: 100 }]), // +7
      col(2, '2026-11-03', [{ name: 'Beta', count: 200 }]), // -7
      col(3, '2026-11-18', [{ name: 'Gamma', count: 300 }]), // +8
    ]);
    expect(result.matchesByEventId.get(1)?.matchedBy).toBe('name_near_date');
    expect(result.matchesByEventId.get(2)?.matchedBy).toBe('name_near_date');
    expect(result.matchesByEventId.has(3)).toBe(false);
    expect(result.standalone.map((s) => s.collection.collectionId)).toEqual([3]);
  });

  it('counts day differences by calendar day across month and year ends', () => {
    const events = [ev(1, 'Acme', '2026-12-30')];
    const result = pairEventsWithCollections(events, [col(1, '2027-01-04', [{ name: 'Acme', count: 100 }])]);
    expect(result.matchesByEventId.get(1)?.matchedBy).toBe('name_near_date');
  });

  it('goes to the closest event with that name', () => {
    const events = [ev(1, 'Acme', '2026-11-02'), ev(2, 'Acme', '2026-11-09')];
    const result = pairEventsWithCollections(events, [col(1, '2026-11-08', [{ name: 'Acme', count: 100 }])]);
    expect([...result.matchesByEventId.keys()]).toEqual([2]);
  });

  it('leaves it unpaired when two events are equally close', () => {
    const events = [ev(1, 'Acme', '2026-11-02'), ev(2, 'Acme', '2026-11-08')];
    const result = pairEventsWithCollections(events, [col(1, '2026-11-05', [{ name: 'Acme', count: 100 }])]);
    expect(result.matchesByEventId.size).toBe(0);
    expect(result.standalone).toHaveLength(1);
  });

  it('a same-day match wins; the event then takes no nearby collection', () => {
    const events = [ev(1, 'Acme', '2026-11-05')];
    const result = pairEventsWithCollections(events, [
      col(1, '2026-11-07', [{ name: 'Acme', count: 100 }]),
      col(2, '2026-11-05', [{ name: 'Acme', count: 300 }]),
    ]);
    expect(result.matchesByEventId.get(1)).toMatchObject({ matchedBy: 'name_date', actualCount: 300, collectionIds: [2] });
    expect(result.standalone.map((s) => s.collection.collectionId)).toEqual([1]);
  });

  it('never window-pairs into an event with a linked collection or a cancelled event', () => {
    const events = [ev(1, 'Acme', '2026-11-05'), ev(2, 'Beta', '2026-11-05', { status: 'declined' })];
    const result = pairEventsWithCollections(events, [
      col(1, '2026-11-05', [{ name: 'Acme', count: 300 }], 1),
      col(2, '2026-11-07', [{ name: 'Acme', count: 100 }]),
      col(3, '2026-11-07', [{ name: 'Beta', count: 100 }]),
    ]);
    expect(result.matchesByEventId.get(1)).toMatchObject({ matchedBy: 'link', actualCount: 300 });
    expect(result.matchesByEventId.has(2)).toBe(false);
    expect(result.standalone.map((s) => s.collection.collectionId)).toEqual([2, 3]);
  });

  it('an event takes only its closest nearby collection; a tie leaves both unpaired', () => {
    const one = pairEventsWithCollections([ev(1, 'Acme', '2026-11-05')], [
      col(1, '2026-11-09', [{ name: 'Acme', count: 100 }]),
      col(2, '2026-11-06', [{ name: 'Acme', count: 200 }]),
    ]);
    expect(one.matchesByEventId.get(1)).toMatchObject({ actualCount: 200, collectionIds: [2] });
    expect(one.standalone.map((s) => s.collection.collectionId)).toEqual([1]);

    const tie = pairEventsWithCollections([ev(1, 'Acme', '2026-11-05')], [
      col(1, '2026-11-03', [{ name: 'Acme', count: 100 }]),
      col(2, '2026-11-07', [{ name: 'Acme', count: 200 }]),
    ]);
    expect(tie.matchesByEventId.size).toBe(0);
    expect(tie.standalone).toHaveLength(2);
  });

  it('peels the window-matched group off a multi-group collection', () => {
    const result = pairEventsWithCollections([ev(1, 'Acme', '2026-11-05')], [
      col(7, '2026-11-08', [{ name: 'Scout Troop 12', count: 150 }, { name: 'Acme', count: 600 }]),
    ]);
    expect(result.matchesByEventId.get(1)).toMatchObject({ matchedBy: 'name_near_date', actualCount: 600 });
    expect(result.standalone[0]).toMatchObject({ count: 150, groups: [{ name: 'Scout Troop 12', count: 150 }] });
  });

  it('gives the same result whatever order events and collections arrive in', () => {
    const events = [ev(1, 'Acme', '2026-11-02'), ev(2, 'Acme', '2026-11-12'), ev(3, 'Beta', '2026-11-04')];
    const collections = [
      col(1, '2026-11-04', [{ name: 'Acme', count: 100 }]),
      col(2, '2026-11-03', [{ name: 'Acme', count: 200 }]),
      col(3, '2026-11-14', [{ name: 'Acme', count: 300 }]),
      col(4, '2026-11-06', [{ name: 'Beta', count: 400 }]),
    ];
    const summary = (r: ReturnType<typeof pairEventsWithCollections>) =>
      [...r.matchesByEventId.values()].map((m) => `${m.eventRequestId}:${m.collectionIds}`).sort();
    const forward = summary(pairEventsWithCollections(events, collections));
    const reversed = summary(pairEventsWithCollections([...events].reverse(), [...collections].reverse()));
    expect(forward).toEqual(['1:2', '2:3', '3:4']);
    expect(reversed).toEqual(forward);
  });
});

describe('restrictPairingToPeriod', () => {
  // Pair on all dates, then keep November: what the page and server reports do.
  const forNovember = (events: ReturnType<typeof ev>[], collections: ImpactCollection[]) => {
    const inPeriod = new Set(events.filter((e) => e.scheduledEventDate.slice(0, 7) === '2026-11').map((e) => e.id));
    return restrictPairingToPeriod(pairEventsWithCollections(events, collections), inPeriod, '2026-11-01', '2026-12-01');
  };

  it('an event at the end of the period keeps its drop-off logged after the period', () => {
    const result = forNovember([ev(1, 'Acme', '2026-11-29')], [col(1, '2026-12-02', [{ name: 'Acme', count: 500 }])]);
    expect(result.matchesByEventId.get(1)).toMatchObject({ matchedBy: 'name_near_date', actualCount: 500 });
    expect(result.standalone).toHaveLength(0);
  });

  it('a drop-off in the period for an event before it is left to that event, not counted again', () => {
    const result = forNovember([ev(1, 'Acme', '2026-10-30')], [col(1, '2026-11-02', [{ name: 'Acme', count: 500 }])]);
    expect(result.matchesByEventId.size).toBe(0);
    expect(result.standalone).toHaveLength(0);
  });

  it('keeps unpaired collections only when logged in the period', () => {
    const result = forNovember([], [
      col(1, '2026-10-31', [{ name: 'A', count: 1 }]),
      col(2, '2026-11-01', [{ name: 'B', count: 2 }]),
      col(3, '2026-11-30', [{ name: 'C', count: 3 }]),
      col(4, '2026-12-01', [{ name: 'D', count: 4 }]),
    ]);
    expect(result.standalone.map((s) => s.collection.collectionId)).toEqual([2, 3]);
  });
});

describe('toImpactCollection', () => {
  it('reads the JSONB groups, falling back to the legacy columns', () => {
    expect(
      toImpactCollection({ id: 1, collectionDate: '2026-11-05', groupCollections: [{ name: 'A', count: 5 }] }).groups,
    ).toEqual([{ name: 'A', count: 5 }]);
    expect(
      toImpactCollection({ id: 2, collectionDate: '2026-11-05', groupCollections: [], group1Name: 'B', group1Count: 7 }).groups,
    ).toEqual([{ name: 'B', count: 7 }]);
  });

  it('parses group_collections stored as a JSON string', () => {
    expect(
      toImpactCollection({ id: 3, collectionDate: '2026-11-05', groupCollections: '[{"name":"C","count":9}]' }).groups,
    ).toEqual([{ name: 'C', count: 9 }]);
  });
});
