// The route module imports storage, which needs a database URL at import time.
// Nothing here queries it, so a placeholder is enough.
process.env.DATABASE_URL ||= 'postgres://test:test@127.0.0.1:1/test';

let buildCatalog: typeof import('../routes/collections/groups-catalog').buildCatalog;

beforeAll(async () => {
  ({ buildCatalog } = await import('../routes/collections/groups-catalog'));
});

// Minimal fixtures: buildCatalog only reads the fields set here.
const request = (over: Record<string, unknown>) => ({
  id: 1,
  organizationName: 'Allied World',
  department: null,
  firstName: 'Pat',
  lastName: 'Lee',
  email: 'pat@example.org',
  phone: '',
  status: 'completed',
  desiredEventDate: new Date('2025-03-10T12:00:00Z'),
  createdAt: new Date('2025-02-01T12:00:00Z'),
  estimatedSandwichCount: 100,
  partnerOrganizations: null,
  ...over,
});

const collection = (
  id: number,
  date: string,
  groups: Array<{ name: string; count: number; department?: string }>,
) => ({
  id,
  collectionDate: date,
  groupCollections: groups,
  group1Name: null,
  group2Name: null,
});

const run = (requests: unknown[], collections: unknown[]) =>
  buildCatalog(requests as any, collections as any, [], new Map(), 'aggregated');

describe('buildCatalog', () => {
  it('skips a collection within 7 days of a request from a fuzzy-matching org', () => {
    const orgs = run(
      [request({})],
      [collection(1, '2025-03-14', [{ name: 'Allied World Assurance', count: 300 }])],
    );
    expect(orgs).toHaveLength(1);
    expect(orgs[0].departments[0].actualSandwichTotal).toBe(0);
  });

  it('merges a later collection into the fuzzy-matching request card', () => {
    const orgs = run(
      [request({})],
      [collection(1, '2025-06-01', [{ name: 'Allied World Assurance', count: 300 }])],
    );
    expect(orgs).toHaveLength(1);
    expect(orgs[0].departments[0].actualSandwichTotal).toBe(300);
    expect(orgs[0].departments[0].isFromCollectionOnly).toBe(false);
  });

  it('merges collection-only orgs into a historical card created earlier in the pass', () => {
    const orgs = run(
      [],
      [
        // Departments differ only in case: they stay separate entries until the merge
        // step, where department matching is case-insensitive.
        collection(1, '2024-01-05', [{ name: 'Peachtree Rotary', count: 50, department: 'Outreach' }]),
        collection(2, '2024-02-05', [{ name: 'Peachtree Rotary Club', count: 70, department: 'outreach' }]),
      ],
    );
    const all = orgs.flatMap(o => o.departments);
    const historical = all.find(d => d.isFromCollectionOnly && d.actualSandwichTotal >= 50)!;
    // The first org becomes a historical card; the second fuzzy-matches it and adds to it.
    expect(historical.actualSandwichTotal).toBe(120);
  });

  it('keeps unrelated orgs separate', () => {
    const orgs = run(
      [request({})],
      [collection(1, '2025-06-01', [{ name: 'Kiwanis Club of Decatur', count: 40 }])],
    );
    expect(orgs).toHaveLength(2);
  });
});
