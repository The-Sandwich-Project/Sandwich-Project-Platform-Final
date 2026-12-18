/**
 * When the database failed, 121 write methods on the storage wrapper (users,
 * passwords, sandwich collections, hosts, projects, ...) quietly saved into
 * the in-memory fallback and reported success. That copy is empty in
 * production, private to one server process and gone on restart, so the user
 * saw "saved" and the data was lost. Writes now retry and then fail with the
 * real error; reads still fall back.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';

jest.mock('../../server/utils/production-safe-logger', () => ({
  logger: { log: jest.fn(), warn: jest.fn(), error: jest.fn(), info: jest.fn(), debug: jest.fn() },
}));

const dbDown = () => Promise.reject(Object.assign(new Error('relation does not exist'), { code: '42P01' }));

describe('storage wrapper writes never land in memory', () => {
  let wrapper: any;
  let memory: Record<string, jest.Mock>;

  beforeAll(() => {
    process.env.DATABASE_URL ||= 'postgres://test:test@127.0.0.1:1/never-connected';
    wrapper = require('../../server/storage-wrapper').storage;
  });

  beforeEach(() => {
    memory = {
      createSandwichCollection: jest.fn().mockResolvedValue({ id: 1 }),
      setUserPassword: jest.fn().mockResolvedValue(true),
      deleteSandwichCollection: jest.fn().mockResolvedValue(false),
      getAllSandwichCollections: jest.fn().mockResolvedValue([]),
      logUserActivity: jest.fn().mockResolvedValue({ id: 1 }),
    };
    wrapper.fallbackStorage = memory;
  });

  it('a failed write throws instead of saving in memory', async () => {
    wrapper.primaryStorage = { createSandwichCollection: dbDown, setUserPassword: dbDown };
    await expect(wrapper.createSandwichCollection({ hostName: 'x' })).rejects.toThrow('relation does not exist');
    await expect(wrapper.setUserPassword('u1', 'hash')).rejects.toThrow('relation does not exist');
    expect(memory.createSandwichCollection).not.toHaveBeenCalled();
    expect(memory.setUserPassword).not.toHaveBeenCalled();
  });

  it('a write still retries a brief connection error and succeeds', async () => {
    const create = jest
      .fn()
      .mockRejectedValueOnce(Object.assign(new Error('fetch failed'), {}))
      .mockResolvedValueOnce({ id: 42 });
    wrapper.primaryStorage = { createSandwichCollection: create };
    await expect(wrapper.createSandwichCollection({})).resolves.toEqual({ id: 42 });
    expect(create).toHaveBeenCalledTimes(2);
    // The only memory write is the existing cache copy made after the database
    // saved it, carrying the database's id.
    expect(memory.createSandwichCollection).toHaveBeenCalledTimes(1);
    expect(memory.createSandwichCollection).toHaveBeenCalledWith({ id: 42 });
  });

  it('a failed collection delete throws instead of saying "not found"', async () => {
    wrapper.primaryStorage = { deleteSandwichCollection: dbDown };
    await expect(wrapper.deleteSandwichCollection(5)).rejects.toThrow('relation does not exist');
    expect(memory.deleteSandwichCollection).not.toHaveBeenCalled();
  });

  it('reads and activity logging still fall back (unchanged)', async () => {
    wrapper.primaryStorage = { getAllSandwichCollections: dbDown, logUserActivity: dbDown };
    await expect(wrapper.getAllSandwichCollections()).resolves.toEqual([]);
    expect(memory.getAllSandwichCollections).toHaveBeenCalled();
    await wrapper.logUserActivity({});
    expect(memory.logUserActivity).toHaveBeenCalled();
  });

  it('every write method that can fall back is marked as a write', () => {
    // Guards new methods: a create/update/delete/... that uses executeWithFallback
    // without { isWriteOperation: true } would bring the silent loss back.
    const src = readFileSync(path.join(__dirname, '../../server/storage-wrapper.ts'), 'utf8');
    const telemetry = new Set(['logUserActivity', 'logDocumentAccess', 'updateUserLastActive']);
    const unmarked = src
      .split(/\n  async (?=\w+\()/)
      .slice(1)
      .filter((body) => {
        const name = body.match(/^(\w+)/)![1];
        return (
          /^(create|update|delete|add|remove|set|mark|insert|upsert|save|record|toggle|archive|restore|assign|approve|reject|complete|release|revoke|grant|like|unlike|log)/.test(name) &&
          !telemetry.has(name) &&
          body.includes('executeWithFallback(') &&
          !body.includes('isWriteOperation: true')
        );
      })
      .map((body) => body.match(/^(\w+)/)![1]);
    expect(unmarked).toEqual([]);
  });
});
