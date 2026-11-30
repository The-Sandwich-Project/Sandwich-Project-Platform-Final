import { toAnalyticsRow } from '../services/collections/analytics-rows';

describe('toAnalyticsRow', () => {
  const full = {
    id: 7,
    collectionDate: '2025-03-06',
    hostName: 'Dunwoody',
    individualSandwiches: 120,
    individualDeli: 40,
    individualTurkey: null,
    individualHam: null,
    individualPbj: 80,
    individualGeneric: null,
    group1Name: 'Legacy Group',
    group1Count: 30,
    group2Name: null,
    group2Count: null,
    groupCollections: [{ name: 'Scouts', count: 50, deli: 50 }],
    createdBy: 'user-1',
    createdByName: 'Pat Lee',
    submittedAt: new Date('2025-03-06T18:00:00Z'),
    submissionMethod: 'standard',
    deletedAt: null,
    deletedBy: null,
    eventRequestId: 12,
  };

  it('keeps every field the analytics read, unchanged', () => {
    const row = toAnalyticsRow(full as any);
    expect(row).toEqual({
      id: 7,
      collectionDate: '2025-03-06',
      hostName: 'Dunwoody',
      individualSandwiches: 120,
      individualDeli: 40,
      individualTurkey: null,
      individualHam: null,
      individualPbj: 80,
      individualGeneric: null,
      group1Name: 'Legacy Group',
      group1Count: 30,
      group2Name: null,
      group2Count: null,
      groupCollections: [{ name: 'Scouts', count: 50, deli: 50 }],
    });
  });

  it('drops who entered the row, audit and event-link fields', () => {
    const row = toAnalyticsRow(full as any) as Record<string, unknown>;
    for (const key of ['createdBy', 'createdByName', 'submittedAt', 'submissionMethod', 'deletedAt', 'deletedBy', 'eventRequestId']) {
      expect(row).not.toHaveProperty(key);
    }
  });
});
