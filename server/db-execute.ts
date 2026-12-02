import type { SQL, SQLWrapper } from 'drizzle-orm';
import type { PgDialect } from 'drizzle-orm/pg-core';

/**
 * RAW SQL ON BOTH DRIVERS
 *
 * Production uses Neon's HTTP client, dev uses node-postgres (see
 * server/sql-client.ts). The Neon client only accepts SQL *text*: handing it a
 * Drizzle `sql\`...\`` object sends `{"query":""}` and the call silently returns
 * nothing. Every raw query must be compiled to text + params first; these
 * helpers do that in one place.
 */

export interface CompiledQuery {
  text: string;
  params: unknown[];
}

function isSqlWrapper(value: unknown): value is SQLWrapper {
  return (
    !!value &&
    typeof value === 'object' &&
    typeof (value as SQLWrapper).getSQL === 'function'
  );
}

/** Turn a Drizzle `sql\`\`` expression (or a plain SQL string) into text + params. */
export function compileQuery(
  dialect: PgDialect,
  query: SQL | SQLWrapper | string
): CompiledQuery {
  let compiled: CompiledQuery;
  if (typeof query === 'string') {
    compiled = { text: query, params: [] };
  } else if (isSqlWrapper(query)) {
    const { sql, params } = dialect.sqlToQuery(query.getSQL());
    compiled = { text: sql, params };
  } else {
    throw new TypeError(
      'Raw query must be a Drizzle sql`...` expression or a SQL string'
    );
  }
  if (!compiled.text.trim()) {
    // Refuse rather than send an empty query that "succeeds" with no rows.
    throw new Error('Refusing to run an empty SQL query');
  }
  return compiled;
}

/**
 * The array-with-extras shape `db.execute` returns on both drivers: iterate or
 * index it like an array, or read `.rows` / `.rowCount` like a pg QueryResult.
 */
export type ExecuteResult<T = Record<string, unknown>> = T[] & {
  rows: T[];
  rowCount: number | null;
};

export function toExecuteResult<T>(
  rows: T[],
  rowCount: number | null | undefined
): ExecuteResult<T> {
  const result = [...rows] as ExecuteResult<T>;
  result.rows = rows;
  result.rowCount = rowCount ?? rows.length;
  return result;
}

/** Neon's `sql(text, params, { fullResults: true })` result. */
interface NeonFullResult {
  rows: any[];
  rowCount: number | null;
}
export type NeonQueryFn = (
  text: string,
  params: unknown[],
  opts: { fullResults: true }
) => Promise<NeonFullResult>;

/** `db.execute` replacement for the Neon HTTP driver. */
export function createNeonExecute(dialect: PgDialect, neonClient: NeonQueryFn) {
  return async (query: SQL | SQLWrapper | string): Promise<ExecuteResult<any>> => {
    const { text, params } = compileQuery(dialect, query);
    const result = await neonClient(text, params, { fullResults: true });
    return toExecuteResult(result.rows, result.rowCount);
  };
}
