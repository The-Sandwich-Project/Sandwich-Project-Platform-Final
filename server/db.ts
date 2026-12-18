import { neon } from '@neondatabase/serverless';
import { sql, type SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import { drizzle } from 'drizzle-orm/neon-http';
import * as schema from '@shared/schema';
import type { NeonHttpDatabase } from 'drizzle-orm/neon-http';
import { drizzle as drizzlePg } from 'drizzle-orm/node-postgres';
import { createSqlClient, getPgPool, isNeonDatabaseUrl } from './sql-client';
import {
  compileQuery,
  createNeonExecute,
  toExecuteResult,
  type NeonQueryFn,
} from './db-execute';
import { logger } from './utils/production-safe-logger';
import {
  getDatabaseUrl,
  getDatabaseBranch,
  isProduction,
  databaseInfo,
} from './db-url';

/**
 * DATABASE CONNECTION
 *
 * Uses centralized database URL configuration from server/db-url.ts.
 * All database URL selection logic is in one place.
 */

const databaseUrl = getDatabaseUrl();
const dbBranch = getDatabaseBranch();

if (!databaseUrl) {
  throw new Error(
    'Database URL not configured. Please set DEV_DATABASE_URL for development or DATABASE_URL for production in Replit Secrets.'
  );
}
const configuredDatabaseUrl: string = databaseUrl;

// Fix TypeScript union type issue by using a single concrete type
// This prevents "expression is not callable" errors when using db.select/insert/update/delete
type DB = NeonHttpDatabase<typeof schema>;

// Clear startup log showing environment AND database branch
logger.log(
  `🗄️ Running in ${isProduction ? 'PRODUCTION' : 'DEVELOPMENT'} mode, connected to ${dbBranch} database`
);

// Re-export databaseInfo for backward compatibility
export { databaseInfo };

/**
 * Creates an isolated HTTP client for callers that need request-specific fetch
 * behavior, such as cancellation. Normal application queries use `db` below.
 */
export function createDbWithFetchOptions(
  fetchOptions: Record<string, unknown>
): DB {
  if (!useNeonDriver) {
    // node-postgres has no fetch to abort; callers still enforce their own
    // timeout around the promise, so the shared pool-backed db is fine here.
    return db;
  }
  const client = neon(configuredDatabaseUrl, { fetchOptions });
  return drizzle(client, {
    schema,
    logger: false,
  }) as DB;
}

// Neon hosts (production) use the Neon HTTP driver. Anything else — e.g.
// Replit's built-in dev Postgres ("helium") — can't speak that protocol,
// so it gets a regular node-postgres pool. See server/sql-client.ts.
const useNeonDriver = isNeonDatabaseUrl(configuredDatabaseUrl);
logger.log(
  `🔌 Database driver: ${useNeonDriver ? 'Neon HTTP' : 'node-postgres'}`
);

const sqlClient = createSqlClient(configuredDatabaseUrl);
const pgDialect = new PgDialect();
const db: DB = useNeonDriver
  ? (drizzle(neon(configuredDatabaseUrl), { schema, logger: false }) as DB)
  : (drizzlePg(getPgPool(configuredDatabaseUrl), {
      schema,
      logger: false,
    }) as unknown as DB);

// Raw `db.execute(...)` returns the same thing on both drivers: an array of
// rows that also has `.rows` and `.rowCount` (see server/db-execute.ts).
if (useNeonDriver) {
  // The raw Neon client only takes SQL text. Passing it a Drizzle sql`` object
  // sent an empty query, so compile first.
  (db as any).execute = createNeonExecute(
    pgDialect,
    sqlClient as unknown as NeonQueryFn
  );
} else {
  // node-postgres returns a QueryResult ({ rows, rowCount }).
  const pgExecute = (db as any).execute.bind(db);
  (db as any).execute = async (query: any) => {
    const result =
      typeof query === 'string'
        ? await getPgPool(configuredDatabaseUrl).query(query)
        : await pgExecute(query);
    return toExecuteResult(result.rows, result.rowCount);
  };
}

/**
 * Runs `fn` in a database transaction: every write in it is saved, or none is.
 * Use it whenever one action writes more than one row or table.
 *
 * `db` can't do this in production: the Neon HTTP driver has no transactions.
 * So on Neon this uses a small node-postgres pool to the same database (Neon
 * also speaks ordinary Postgres). Its connections close after 10 seconds idle,
 * so it doesn't keep the database awake. Elsewhere (dev) it uses `db` itself.
 *
 * Inside `fn`, use `tx` for every query, not `db`: `db` runs outside the
 * transaction. Don't send email or texts inside it; send after it returns.
 */
let transactionDb: ReturnType<typeof drizzlePg<typeof schema>> | null = null;
export async function withTransaction<T>(fn: (tx: DB) => Promise<T>): Promise<T> {
  if (!useNeonDriver) {
    return (db as any).transaction((tx: unknown) => fn(tx as DB));
  }
  if (!transactionDb) {
    transactionDb = drizzlePg(
      getPgPool(configuredDatabaseUrl, { max: 3, idleTimeoutMillis: 10_000 }),
      { schema, logger: false }
    );
  }
  return transactionDb.transaction((tx) => fn(tx as unknown as DB));
}

/**
 * Execute a Drizzle SQL expression and return its rows, on either driver.
 * Prefer this over `db.execute` for raw SQL. Writes that need a count should
 * use `RETURNING` and read `.length`.
 */
export async function executeRawSql<T extends Record<string, unknown>>(
  query: SQL
): Promise<T[]> {
  const { text, params } = compileQuery(pgDialect, query);
  return sqlClient(text, params) as Promise<T[]>;
}

export { db, sqlClient };
