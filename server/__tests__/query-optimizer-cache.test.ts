import { QueryOptimizer } from '../performance/query-optimizer';

describe('QueryOptimizer.getCachedQuery', () => {
  beforeEach(() => QueryOptimizer.invalidateCache(''));

  it('caches a result for later calls', async () => {
    let calls = 0;
    const load = async () => ++calls;
    expect(await QueryOptimizer.getCachedQuery('test-a', load, 60000)).toBe(1);
    expect(await QueryOptimizer.getCachedQuery('test-a', load, 60000)).toBe(1);
  });

  it('does not store a read that was in flight when the cache was cleared', async () => {
    let release!: (v: string) => void;
    const slowOldRead = QueryOptimizer.getCachedQuery(
      'test-b',
      () => new Promise<string>((resolve) => { release = resolve; }),
      60000,
    );
    // A write clears the cache while the old read is still waiting on the database.
    QueryOptimizer.invalidateCache('test-b');
    release('before the write');
    // The old read still answers its own caller...
    expect(await slowOldRead).toBe('before the write');
    // ...but the next caller gets a fresh read, not the pre-write data.
    expect(await QueryOptimizer.getCachedQuery('test-b', async () => 'after the write', 60000))
      .toBe('after the write');
  });
});
