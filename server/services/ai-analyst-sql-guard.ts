const ALLOWED_RELATIONS = ['analyst_events', 'analyst_collections'] as const;
export type AnalystRelation = (typeof ALLOWED_RELATIONS)[number];

export const MAX_ANALYST_QUERY_ROWS = 500;
export const MAX_ANALYST_QUERY_LENGTH = 12_000;

export type AnalystSqlGuardResult =
  | {
      ok: true;
      sql: string;
      relations: AnalystRelation[];
      limitApplied: boolean;
    }
  | { ok: false; error: string };

function stripLiteralsAndComments(sql: string): string {
  const characters = sql.split('');
  let index = 0;

  const blank = (start: number, end: number) => {
    for (let cursor = start; cursor < end; cursor += 1) {
      if (characters[cursor] !== '\n') characters[cursor] = ' ';
    }
  };

  while (index < sql.length) {
    const pair = sql.slice(index, index + 2);
    if (pair === '--') {
      const end = sql.indexOf('\n', index);
      blank(index, end === -1 ? sql.length : end);
      index = end === -1 ? sql.length : end;
      continue;
    }
    if (pair === '/*') {
      const end = sql.indexOf('*/', index + 2);
      blank(index, end === -1 ? sql.length : end + 2);
      index = end === -1 ? sql.length : end + 2;
      continue;
    }
    if (sql[index] === "'") {
      let end = index + 1;
      while (end < sql.length) {
        if (sql[end] === "'" && sql[end + 1] === "'") {
          end += 2;
          continue;
        }
        if (sql[end] === "'") {
          end += 1;
          break;
        }
        end += 1;
      }
      blank(index, end);
      index = end;
      continue;
    }
    if (sql[index] === '"') {
      const end = sql.indexOf('"', index + 1);
      blank(index, end === -1 ? sql.length : end + 1);
      index = end === -1 ? sql.length : end + 1;
      continue;
    }
    index += 1;
  }

  return characters.join('');
}

const FORBIDDEN_KEYWORDS = [
  'insert',
  'update',
  'delete',
  'truncate',
  'drop',
  'alter',
  'create',
  'replace',
  'merge',
  'upsert',
  'grant',
  'revoke',
  'comment',
  'copy',
  'set',
  'reset',
  'show',
  'begin',
  'commit',
  'rollback',
  'savepoint',
  'prepare',
  'execute',
  'deallocate',
  'call',
  'do',
  'vacuum',
  'analyze',
  'refresh',
  'lock',
  'listen',
  'notify',
  'pg_sleep',
  'dblink',
  'lo_import',
  'lo_export',
  'pg_read_file',
  'pg_read_binary_file',
  'pg_ls_dir',
] as const;

const SAFE_FUNCTIONS = new Set([
  'abs',
  'age',
  'concat',
  'concat_ws',
  'corr',
  'date',
  'generate_series',
  'initcap',
  'json_array_elements',
  'json_array_length',
  'jsonb_array_elements_text',
  'make_date',
  'make_interval',
  'mod',
  'mode',
  'now',
  'position',
  'power',
  'regr_slope',
  'sign',
  'split_part',
  'sqrt',
  'stddev',
  'stddev_pop',
  'stddev_samp',
  'timezone',
  'to_number',
  'to_timestamp',
  'variance',
  'array_agg',
  'avg',
  'bool_and',
  'bool_or',
  'cast',
  'ceil',
  'coalesce',
  'count',
  'date_part',
  'date_trunc',
  'dense_rank',
  'extract',
  'first_value',
  'floor',
  'greatest',
  'jsonb_array_elements',
  'jsonb_array_length',
  'jsonb_each',
  'jsonb_each_text',
  'jsonb_extract_path_text',
  'jsonb_typeof',
  'lag',
  'last_value',
  'lead',
  'least',
  'length',
  'lower',
  'max',
  'min',
  'nullif',
  'ntile',
  'percentile_cont',
  'percentile_disc',
  'rank',
  'round',
  'row_number',
  'string_agg',
  'substring',
  'sum',
  'to_char',
  'to_date',
  'trim',
  'upper',
]);

// SQL keywords that are often followed by "(" without being a function call:
// `a AND (b OR c)`, `THEN (SELECT ...)`, `JOIN LATERAL (...)`, `= ANY(...)`,
// `USING (id)`, `UNION ALL (SELECT ...)`, `(VALUES (1), (2))`. Postgres
// doesn't allow these words as unquoted function names, and quoted
// identifiers are blanked before this check, so skipping them can't let a
// real function call through.
const NON_FUNCTION_PARENS = new Set([
  'all',
  'and',
  'any',
  'array',
  'as',
  'between',
  'by',
  'case',
  'distinct',
  'else',
  'except',
  'exists',
  'filter',
  'from',
  // mode() / percentile_cont() ... WITHIN GROUP (ORDER BY ...)
  'group',
  'in',
  'intersect',
  'is',
  'join',
  'lateral',
  'not',
  'on',
  'or',
  'over',
  'select',
  'some',
  'then',
  'union',
  'using',
  'values',
  'when',
  'where',
  'with',
]);

// Type names that take a size in parentheses: `x::numeric(10, 2)`,
// `CAST(x AS varchar(20))`. Only skipped right after `::` or `AS`, where they
// are a type, not a call.
const SIZED_TYPE_NAMES = new Set([
  'numeric',
  'decimal',
  'varchar',
  'char',
  'character',
  'timestamp',
  'timestamptz',
  'time',
  'interval',
]);

function findUnsafeFunction(skeleton: string): string | null {
  const functionPattern = /\b([a-z_][a-z0-9_$]*)\s*\(/gi;
  let match: RegExpExecArray | null;
  while ((match = functionPattern.exec(skeleton)) !== null) {
    const name = match[1].toLowerCase();
    if (NON_FUNCTION_PARENS.has(name)) continue;
    if (
      SIZED_TYPE_NAMES.has(name) &&
      /(?:::|\bas)\s*$/i.test(skeleton.slice(0, match.index))
    ) {
      continue;
    }
    if (!SAFE_FUNCTIONS.has(name)) return name;
  }
  return null;
}

// EXTRACT(YEAR FROM d), SUBSTRING(s FROM 1 FOR 4), TRIM(BOTH ' ' FROM s),
// OVERLAY(... FROM ...) and POSITION(a IN b) use FROM/IN as argument syntax,
// not as a table reference. Blank those keywords out before relation
// extraction so a column name after them isn't mistaken for a table.
const KEYWORD_ARGUMENT_FUNCTIONS = new Set([
  'extract',
  'substring',
  'trim',
  'overlay',
  'position',
]);

export function blankFunctionArgumentKeywords(skeleton: string): string {
  const characters = skeleton.split('');
  // Stack of open parens; true when the paren opens a keyword-argument function.
  const parens: boolean[] = [];
  const tokenPattern = /[a-z_][a-z0-9_$]*|\(|\)/gi;
  let previousWord: string | null = null;
  let match: RegExpExecArray | null;
  while ((match = tokenPattern.exec(skeleton)) !== null) {
    const token = match[0];
    if (token === '(') {
      parens.push(
        previousWord !== null && KEYWORD_ARGUMENT_FUNCTIONS.has(previousWord)
      );
      previousWord = null;
      continue;
    }
    if (token === ')') {
      parens.pop();
      previousWord = null;
      continue;
    }
    const word = token.toLowerCase();
    if (
      parens.length > 0 &&
      parens[parens.length - 1] &&
      (word === 'from' || word === 'for' || word === 'in')
    ) {
      for (let i = match.index; i < match.index + token.length; i += 1) {
        characters[i] = ' ';
      }
    }
    // Only a word immediately followed by "(" names a function.
    const next = skeleton.slice(tokenPattern.lastIndex).match(/^\s*\(/);
    previousWord = next ? word : null;
  }
  return characters.join('');
}

// Words that can follow a FROM-list entry but never belong to it: clause
// keywords and anything that starts another query.
const RELATION_SCAN_STOP_WORDS = new Set([
  'select',
  'from',
  'join',
  'table',
  'where',
  'group',
  'having',
  'order',
  'limit',
  'offset',
  'union',
  'intersect',
  'except',
  'window',
  'on',
  'using',
  'returning',
  'values',
  'with',
]);

function extractRelations(skeleton: string): {
  relations: string[];
  cteNames: Set<string>;
} {
  const cteNames = new Set<string>();
  const ctePattern = /(?:\bwith\b|,)\s*([a-z_][a-z0-9_$]*)\s+as\s*\(/gi;
  let cteMatch: RegExpExecArray | null;
  while ((cteMatch = ctePattern.exec(skeleton)) !== null) {
    cteNames.add(cteMatch[1].toLowerCase());
  }

  const tokens = skeleton.match(/[a-z_][a-z0-9_$]*|[(),.]|\S/gi) ?? [];
  const relations = new Set<string>();
  const terminators = new Set([
    'where',
    'group',
    'having',
    'order',
    'limit',
    'offset',
    'union',
    'intersect',
    'except',
    'window',
    'on',
    'using',
  ]);
  const joinWords = new Set([
    'join',
    'inner',
    'left',
    'right',
    'full',
    'cross',
    'outer',
    'natural',
    'lateral',
  ]);

  let index = 0;
  while (index < tokens.length) {
    const token = tokens[index].toLowerCase();
    // `TABLE t` is shorthand for `SELECT * FROM t`, so it names a relation
    // just like FROM and JOIN do.
    if (token !== 'from' && token !== 'join' && token !== 'table') {
      index += 1;
      continue;
    }

    index += 1;
    let expectsRelation = true;
    while (index < tokens.length) {
      const current = tokens[index];
      const normalized = current.toLowerCase();

      if (!expectsRelation) {
        // A keyword that starts another clause or query ends this FROM
        // list. Stop without consuming it, so the outer scan still sees a
        // FROM or JOIN after it (`... e UNION SELECT x FROM users`).
        if (RELATION_SCAN_STOP_WORDS.has(normalized)) break;
        if (current === ',') {
          expectsRelation = true;
          index += 1;
          continue;
        }
        if (joinWords.has(normalized)) {
          expectsRelation = true;
          index += 1;
          continue;
        }
        if (normalized === 'as') {
          index += 2;
          continue;
        }
        if (/^[a-z_][a-z0-9_$]*$/i.test(current)) {
          index += 1;
          continue;
        }
        break;
      }

      if (joinWords.has(normalized) || normalized === 'only') {
        index += 1;
        continue;
      }
      // A subquery (`JOIN (SELECT ... FROM t) u`, `, LATERAL (...)`): stop
      // here and let the outer scan walk into it, so the FROM inside is
      // checked like any other.
      if (current === '(') break;
      if (
        terminators.has(normalized) ||
        !/^[a-z_][a-z0-9_$]*$/i.test(current)
      ) {
        break;
      }

      let relation = current;
      index += 1;
      if (
        tokens[index] === '.' &&
        tokens[index + 1] &&
        /^[a-z_][a-z0-9_$]*$/i.test(tokens[index + 1])
      ) {
        relation = `${relation}.${tokens[index + 1]}`;
        index += 2;
      }

      if (tokens[index] === '(') {
        // A set-returning function (`FROM jsonb_array_elements(x) g`), not a
        // table. Don't skip its arguments: they can hold a subquery
        // (`generate_series((SELECT max(id) FROM t), 10)`), so the outer
        // scan walks through them.
        break;
      }
      relations.add(relation.toLowerCase());
      expectsRelation = false;
    }
  }

  return { relations: [...relations], cteNames };
}

export function guardAnalystSql(rawSql: unknown): AnalystSqlGuardResult {
  if (typeof rawSql !== 'string' || rawSql.trim().length === 0) {
    return { ok: false, error: 'Query was empty.' };
  }
  if (rawSql.length > MAX_ANALYST_QUERY_LENGTH) {
    return {
      ok: false,
      error: `Query exceeds the ${MAX_ANALYST_QUERY_LENGTH.toLocaleString()} character limit.`,
    };
  }

  const sql = rawSql.trim().replace(/;\s*$/, '');
  const skeleton = stripLiteralsAndComments(sql);
  if (skeleton.includes(';')) {
    return {
      ok: false,
      error:
        'Multiple statements are not allowed. Submit one SELECT or WITH query.',
    };
  }
  if (!/^(?:select|with)\b/i.test(skeleton.trimStart())) {
    return {
      ok: false,
      error: 'Only a single read-only SELECT or WITH query is allowed.',
    };
  }
  if (/\bwith\s+recursive\b/i.test(skeleton)) {
    return {
      ok: false,
      error: 'Recursive queries are not available to the Analyst.',
    };
  }
  if (
    /\b(?:pg_catalog|information_schema|pg_toast|pg_temp)\b/i.test(skeleton)
  ) {
    return {
      ok: false,
      error: 'System schemas are not available to the Analyst.',
    };
  }
  if (/\bpg_[a-z0-9_]+\b/i.test(skeleton)) {
    return {
      ok: false,
      error:
        'PostgreSQL administrative functions are not available to the Analyst.',
    };
  }
  if (/\bselect\b[\s\S]*\binto\b/i.test(skeleton)) {
    return {
      ok: false,
      error: 'SELECT INTO is not allowed in read-only Analyst queries.',
    };
  }
  if (
    /\bfor\s+(?:no\s+key\s+)?(?:update|share|key\s+share)\b/i.test(skeleton)
  ) {
    return {
      ok: false,
      error: 'Row-locking clauses are not allowed in Analyst queries.',
    };
  }

  for (const keyword of FORBIDDEN_KEYWORDS) {
    if (new RegExp(`\\b${keyword}\\b`, 'i').test(skeleton)) {
      return {
        ok: false,
        error: `"${keyword.toUpperCase()}" is not allowed in read-only Analyst queries.`,
      };
    }
  }
  const unsafeFunction = findUnsafeFunction(skeleton);
  if (unsafeFunction) {
    return {
      ok: false,
      error: `Function "${unsafeFunction}" is not in the Analyst read-only function allowlist. Allowed functions: ${[...SAFE_FUNCTIONS].sort().join(', ')}. CURRENT_DATE, CURRENT_TIMESTAMP, INTERVAL literals and ::casts need no function call.`,
    };
  }

  const { relations, cteNames } = extractRelations(
    blankFunctionArgumentKeywords(skeleton)
  );
  const physicalRelations = relations.filter(
    (relation) => !cteNames.has(relation)
  );
  if (physicalRelations.length === 0) {
    return {
      ok: false,
      error: `Query must read ${ALLOWED_RELATIONS.join(' or ')}.`,
    };
  }

  const invalidRelation = physicalRelations.find(
    (relation) => !ALLOWED_RELATIONS.includes(relation as AnalystRelation)
  );
  if (invalidRelation) {
    return {
      ok: false,
      error: `Relation "${invalidRelation}" is unavailable. Allowed relations: ${ALLOWED_RELATIONS.join(', ')}.`,
    };
  }

  return {
    ok: true,
    sql: `SELECT * FROM (${sql}) AS analyst_result LIMIT ${MAX_ANALYST_QUERY_ROWS}`,
    relations: physicalRelations as AnalystRelation[],
    limitApplied: true,
  };
}
