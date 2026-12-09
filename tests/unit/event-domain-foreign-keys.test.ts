/**
 * migrations/20261213_event_domain_foreign_keys.sql must match shared/schema.ts.
 *
 * Migrations are hand-written, so nothing else checks that a foreign key
 * declared in the schema actually exists in the database with the same
 * delete rule (CLAUDE.md schema rule 1). These tests read both and compare.
 */
import fs from 'node:fs';
import path from 'node:path';
import { getTableConfig, type PgTable } from 'drizzle-orm/pg-core';
import {
  createTableRelationsHelpers,
  extractTablesRelationalConfig,
  normalizeRelation,
} from 'drizzle-orm';
import * as schema from '../../shared/schema';
import { EVENT_STATUSES } from '../../shared/event-status-workflow';

const MIGRATION = fs.readFileSync(
  path.join(__dirname, '..', '..', 'migrations', '20261213_event_domain_foreign_keys.sql'),
  'utf8'
);

/** Every "ALTER TABLE t ADD CONSTRAINT ... FOREIGN KEY (c) REFERENCES r(id) ON DELETE x" in the file. */
function migrationForeignKeys() {
  const re =
    /ALTER TABLE (\w+) ADD CONSTRAINT \w+\s+FOREIGN KEY \((\w+)\) REFERENCES (\w+)\(id\) ON DELETE (CASCADE|SET NULL|RESTRICT)/g;
  const found = new Map<string, { target: string; onDelete: string }>();
  for (const m of MIGRATION.matchAll(re)) {
    found.set(`${m[1]}.${m[2]}`, { target: m[3], onDelete: m[4].toLowerCase() });
  }
  return found;
}

/** The same links as declared in shared/schema.ts. */
function schemaForeignKey(table: PgTable, column: string) {
  const fk = getTableConfig(table).foreignKeys.find((f) =>
    f.reference().columns.some((c) => c.name === column)
  );
  if (!fk) return undefined;
  return { target: getTableConfig(fk.reference().foreignTable).name, onDelete: fk.onDelete };
}

const tablesByName = Object.fromEntries(
  Object.values(schema)
    .filter((v): v is PgTable => {
      try {
        getTableConfig(v as PgTable);
        return true;
      } catch {
        return false;
      }
    })
    .map((t) => [getTableConfig(t).name, t])
);

describe('event-domain foreign keys: migration matches shared/schema.ts', () => {
  const fromMigration = migrationForeignKeys();

  it('the migration adds the 12 new links and re-creates 4 existing ones', () => {
    expect(fromMigration.size).toBe(16);
  });

  it.each([...migrationForeignKeys().entries()])(
    '%s has the same target table and delete rule in both places',
    (key, sqlFk) => {
      const [tableName, column] = key.split('.');
      const table = tablesByName[tableName];
      expect(table).toBeDefined();
      expect(schemaForeignKey(table, column)).toEqual(sqlFk);
    }
  );

  it('every step is guarded, so running the file twice is safe', () => {
    // Strip comments, then every statement must be a DO block (each one checks
    // pg_constraint before adding anything).
    const statements = MIGRATION.replace(/--.*$/gm, '')
      .split(/END \$\$;/)
      .map((s) => s.trim())
      .filter(Boolean);
    expect(statements.length).toBe(17);
    for (const s of statements) expect(s.startsWith('DO $$')).toBe(true);
  });

  it('changes no data (backfills belong in --dry-run scripts, schema rule 8)', () => {
    expect(MIGRATION.replace(/--.*$/gm, '')).not.toMatch(/\b(UPDATE|DELETE FROM|INSERT INTO|TRUNCATE)\b/i);
  });
});

describe('event_requests status CHECK', () => {
  const lists = [...MIGRATION.matchAll(/status (?:NOT )?IN \(([^)]*)\)/g)].map((m) =>
    m[1].split(',').map((s) => s.trim().replace(/'/g, ''))
  );

  it('the migration uses the EVENT_STATUSES list everywhere it names statuses', () => {
    expect(lists.length).toBe(2); // the pre-check and the CHECK itself
    for (const list of lists) expect(list).toEqual([...EVENT_STATUSES]);
  });

  it('the schema declares the same CHECK, built from EVENT_STATUSES', () => {
    const check = getTableConfig(schema.eventRequests).checks.find(
      (c) => c.name === 'event_requests_status_check'
    );
    expect(check).toBeDefined();
  });
});

describe('relations()', () => {
  it('every relation in the schema resolves (db.query.* would throw otherwise)', () => {
    const { tables, tableNamesMap } = extractTablesRelationalConfig(
      schema as Record<string, unknown>,
      createTableRelationsHelpers
    );
    for (const table of Object.values(tables)) {
      for (const relation of Object.values(table.relations)) {
        expect(() => normalizeRelation(tables, tableNamesMap, relation)).not.toThrow();
      }
    }
  });
});
