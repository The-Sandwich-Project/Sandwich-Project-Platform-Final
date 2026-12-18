import { neon, neonConfig } from '@neondatabase/serverless';
import { sql } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import {
  compileQuery,
  createNeonExecute,
  toExecuteResult,
  type NeonQueryFn,
} from '../db-execute';

/**
 * Production runs on Neon's HTTP driver. Handing its raw client a Drizzle
 * sql`` object sent `{"query":""}` to the database, so every raw `db.execute`
 * there silently returned nothing. These tests pin the fix.
 */

const dialect = new PgDialect();
// Never contacted: fetch is intercepted below.
const FAKE_NEON_URL = 'postgresql://user:pass@ep-test-123456.us-east-2.aws.neon.tech/neondb';

type CapturedBody = { query: string; params: unknown[] };

/** Swap Neon's fetch for one that records the request and answers with `rows`. */
function interceptNeonFetch(rows: Record<string, unknown>[]) {
  const bodies: CapturedBody[] = [];
  const original = neonConfig.fetchFunction;
  neonConfig.fetchFunction = async (_url: string, init: { body: string }) => {
    bodies.push(JSON.parse(init.body));
    const fields = Object.keys(rows[0] ?? {}).map((name) => ({
      name,
      dataTypeID: 25, // text
    }));
    return new Response(
      JSON.stringify({
        command: 'SELECT',
        rowCount: rows.length,
        // Neon always requests array-mode rows and maps them to objects itself.
        rows: rows.map((r) => Object.values(r)),
        fields,
        rowAsArray: true,
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  };
  return {
    bodies,
    restore: () => {
      neonConfig.fetchFunction = original;
    },
  };
}

describe('compileQuery', () => {
  it('compiles a Drizzle sql`` object to parameterized text', () => {
    const name = "O'Brien Elementary";
    const { text, params } = compileQuery(
      dialect,
      sql`SELECT id FROM organizations WHERE name = ${name} AND id > ${5}`
    );
    expect(text).toBe('SELECT id FROM organizations WHERE name = $1 AND id > $2');
    expect(params).toEqual([name, 5]);
  });

  it('compiles nested fragments (sql.join), as the legacy contact-attempt update uses', () => {
    const setFields = [sql`a = ${1}`, sql`b = ${'x'}`];
    const { text, params } = compileQuery(
      dialect,
      sql`UPDATE t SET ${sql.join(setFields, sql`, `)} WHERE id = ${9}`
    );
    expect(text).toBe('UPDATE t SET a = $1, b = $2 WHERE id = $3');
    expect(params).toEqual([1, 'x', 9]);
  });

  it('passes plain strings through', () => {
    expect(compileQuery(dialect, 'SELECT 1')).toEqual({ text: 'SELECT 1', params: [] });
  });

  it('refuses an empty query instead of sending it', () => {
    expect(() => compileQuery(dialect, '   ')).toThrow(/empty SQL/);
    expect(() => compileQuery(dialect, sql``)).toThrow(/empty SQL/);
  });

  it('rejects values that are not SQL', () => {
    expect(() => compileQuery(dialect, { foo: 1 } as any)).toThrow(TypeError);
  });
});

describe('createNeonExecute (db.execute on the Neon driver)', () => {
  it('passes compiled text and params to the Neon client, never the SQL object', async () => {
    const client = jest.fn(async () => ({ rows: [{ count: 3 }], rowCount: 1 }));
    const execute = createNeonExecute(dialect, client as unknown as NeonQueryFn);

    const result = await execute(sql`SELECT COUNT(*) AS count FROM users WHERE id = ${42}`);

    expect(client).toHaveBeenCalledTimes(1);
    const [text, params, opts] = (client.mock.calls[0] as unknown) as [string, unknown[], unknown];
    expect(typeof text).toBe('string');
    expect(text).toBe('SELECT COUNT(*) AS count FROM users WHERE id = $1');
    expect(params).toEqual([42]);
    expect(opts).toEqual({ fullResults: true });

    // Same shape as the node-postgres branch: an array that also has .rows/.rowCount.
    expect(Array.isArray(result)).toBe(true);
    expect(result[0]).toEqual({ count: 3 });
    expect(result.rows).toEqual([{ count: 3 }]);
    expect(result.rowCount).toBe(1);
  });
});

describe('real Neon HTTP client, fetch intercepted', () => {
  let intercept: ReturnType<typeof interceptNeonFetch>;
  afterEach(() => intercept?.restore());

  it('OLD behaviour: a Drizzle sql`` object passed straight to the client sends an empty query', async () => {
    intercept = interceptNeonFetch([{ health: '1' }]);
    const client = neon(FAKE_NEON_URL) as any;
    await client(sql`SELECT ${1}::int AS health`);
    // This is the production bug: the SQL text never reaches the database.
    expect(intercept.bodies[0].query).toBe('');
  });

  it('db.execute override sends the real SQL text and params', async () => {
    intercept = interceptNeonFetch([{ name: 'Acme' }]);
    const execute = createNeonExecute(
      dialect,
      neon(FAKE_NEON_URL) as unknown as NeonQueryFn
    );

    const result = await execute(sql`SELECT name FROM organizations WHERE id = ${7}`);

    expect(intercept.bodies).toHaveLength(1);
    expect(intercept.bodies[0].query).toBe('SELECT name FROM organizations WHERE id = $1');
    expect(intercept.bodies[0].params).toEqual(['7']); // Neon serializes params as text
    expect(result.rows).toEqual([{ name: 'Acme' }]);
    expect([...result]).toEqual([{ name: 'Acme' }]);
    expect(result.rowCount).toBe(1);
  });

  it('executeRawSql path (compile, then client(text, params)) sends the real SQL', async () => {
    intercept = interceptNeonFetch([{ year: '2024' }]);
    const client = neon(FAKE_NEON_URL);
    const { text, params } = compileQuery(
      dialect,
      sql`SELECT year FROM authoritative_weekly_collections WHERE year < ${2025}`
    );
    const rows = await (client as any)(text, params);

    expect(intercept.bodies[0].query).toBe(
      'SELECT year FROM authoritative_weekly_collections WHERE year < $1'
    );
    expect(intercept.bodies[0].params).toEqual(['2025']);
    expect(rows).toEqual([{ year: '2024' }]);
  });
});

describe('toExecuteResult', () => {
  it('falls back to rows.length when the driver gives no rowCount', () => {
    const r = toExecuteResult([{ a: 1 }, { a: 2 }], null);
    expect(r.rowCount).toBe(2);
    expect(r.length).toBe(2);
  });
});
