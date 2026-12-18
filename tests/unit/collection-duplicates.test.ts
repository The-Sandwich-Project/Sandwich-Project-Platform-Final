const logged = [
  { id: 1, collectionDate: '2026-05-20', hostName: 'Flowery Branch', individualSandwiches: 125, groupCollections: [], createdBy: 'u1', createdByName: 'SMS: 555' },
];

jest.mock('../../server/storage-wrapper', () => ({
  storage: { getAllSandwichCollections: jest.fn(async () => logged) },
}));

import { LoggedCollections } from '../../server/utils/collection-duplicates';

const entry = { collectionDate: '2026-05-20', hostName: 'Flowery Branch', individualSandwiches: 125, groupCollections: [] };

describe('LoggedCollections', () => {
  it('matches an entry that is already logged, but only once', async () => {
    const collections = await LoggedCollections.load();
    expect(collections.claimDuplicate(entry)?.id).toBe(1);
    // A second identical row in the same batch is a separate collection.
    expect(collections.claimDuplicate(entry)).toBeNull();
  });

  it('only matches the same sender when asked to', async () => {
    const collections = await LoggedCollections.load();
    expect(collections.claimDuplicate(entry, { createdBy: 'u2', createdByName: 'SMS: 777' })).toBeNull();
    expect(collections.claimDuplicate(entry, { createdBy: 'u1', createdByName: 'SMS: 555' })?.id).toBe(1);
  });

  it('does not match a different count or day', async () => {
    const collections = await LoggedCollections.load();
    expect(collections.claimDuplicate({ ...entry, individualSandwiches: 126 })).toBeNull();
    expect(collections.claimDuplicate({ ...entry, collectionDate: '2026-05-21' })).toBeNull();
  });
});
