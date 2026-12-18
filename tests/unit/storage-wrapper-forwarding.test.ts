/**
 * Routes use the StorageWrapper as if it were DatabaseStorage. 81 database
 * methods had no pass-through on the wrapper, so calling them threw
 * "is not a function" and the route failed with a 500, including the "Undo"
 * after deleting an event request (restoreEventRequest) or a collection
 * (restoreSandwichCollection), subtasks, compiled agendas, Holding Zone
 * comments and ambassador candidates.
 */
jest.mock('../../server/utils/production-safe-logger', () => ({
  logger: { log: jest.fn(), warn: jest.fn(), error: jest.fn(), info: jest.fn(), debug: jest.fn() },
}));

describe('forwardMissingDatabaseMethods', () => {
  // Imported lazily: the module also builds the real wrapper (see below).
  let forward: (wrapperProto: object, databaseProto: object) => string[];
  beforeAll(() => {
    process.env.DATABASE_URL ||= 'postgres://test:test@127.0.0.1:1/never-connected';
    forward = require('../../server/storage-wrapper').forwardMissingDatabaseMethods;
  });

  class FakeDatabase {
    marker = 'db';
    restoreThing(id: number) {
      return `restored ${id} via ${this.marker}`;
    }
    shared() {
      return 'database version';
    }
  }

  function makeWrapper(primary: unknown) {
    class Wrapper {
      primaryStorage = primary;
      shared() {
        return 'wrapper version';
      }
    }
    const forwarded = forward(Wrapper.prototype, FakeDatabase.prototype);
    return { wrapper: new Wrapper() as any, forwarded };
  }

  it('adds only the methods the wrapper is missing, calling them on the primary storage', () => {
    const { wrapper, forwarded } = makeWrapper(new FakeDatabase());
    expect(forwarded).toEqual(['restoreThing']);
    expect(wrapper.restoreThing(7)).toBe('restored 7 via db'); // `this` is the database
    expect(wrapper.shared()).toBe('wrapper version'); // the wrapper's own method wins
  });

  it('throws a clear error when storage is running in memory-only mode', () => {
    const { wrapper } = makeWrapper({}); // a MemStorage stand-in without the method
    expect(() => wrapper.restoreThing(1)).toThrow(
      'storage.restoreThing needs the database, but storage is running in memory-only mode'
    );
  });
});

describe('the real storage wrapper', () => {
  let storage: any;
  let DatabaseStorage: any;
  beforeAll(() => {
    process.env.DATABASE_URL ||= 'postgres://test:test@127.0.0.1:1/never-connected';
    storage = require('../../server/storage-wrapper').storage;
    DatabaseStorage = require('../../server/database-storage').DatabaseStorage;
  });

  it('has every DatabaseStorage method', () => {
    const missing = Object.getOwnPropertyNames(DatabaseStorage.prototype).filter(
      (name) =>
        name !== 'constructor' &&
        typeof DatabaseStorage.prototype[name] === 'function' &&
        typeof storage[name] !== 'function'
    );
    expect(missing).toEqual([]);
  });

  it.each([
    'restoreEventRequest',
    'restoreSandwichCollection',
    'getSubtasks',
    'createSubtask',
    'promoteTaskToTodo',
    'getMeeting',
    'getCompiledAgendasByMeeting',
    'getHoldingZoneCollaborationComments',
    'acquireHoldingZoneFieldLock',
    'getAllAmbassadorCandidates',
    'getBulkEventCollaborationComments',
  ])('%s, called by a route, is reachable', (name) => {
    expect(typeof storage[name]).toBe('function');
  });

  it('"Undo" after deleting an event reaches the database storage', async () => {
    const realPrimary = storage.primaryStorage;
    const restoreEventRequest = jest.fn().mockResolvedValue(true);
    storage.primaryStorage = { restoreEventRequest };
    try {
      await expect(storage.restoreEventRequest(42)).resolves.toBe(true);
      expect(restoreEventRequest).toHaveBeenCalledWith(42);
    } finally {
      storage.primaryStorage = realPrimary;
    }
  });
});
