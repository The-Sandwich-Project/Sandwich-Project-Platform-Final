// Runs the status_changed_at backfill's SQL against a real Postgres (PGlite).
// npm run test:status-changed-at-backfill
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { build } = require('esbuild');
const { PGlite } = require('@electric-sql/pglite');

async function loadBackfill() {
  const { outputFiles } = await build({
    entryPoints: ['server/utils/status-changed-at-backfill.ts'],
    bundle: true,
    packages: 'external',
    platform: 'node',
    format: 'cjs',
    write: false,
  });
  const mod = { exports: {} };
  new Function('require', 'module', 'exports', outputFiles[0].text)(require, mod, mod.exports);
  return mod.exports;
}

test('fills completed events from the audit log, else the night after the event', async () => {
  const { planStatusChangedAtBackfill, applyStatusChangedAtBackfill, undoStatusChangedAtBackfill } = await loadBackfill();
  const pg = new PGlite();
  const query = (text, params) => pg.query(text, params);
  try {
    await pg.exec(`
      CREATE TABLE event_requests (
        id serial PRIMARY KEY, status text, status_changed_at timestamp,
        scheduled_event_date date, desired_event_date date,
        created_at timestamp, updated_at timestamp
      );
      CREATE TABLE audit_logs (
        id serial PRIMARY KEY, action varchar NOT NULL, table_name varchar NOT NULL,
        record_id varchar NOT NULL, old_data text, new_data text, "timestamp" timestamp NOT NULL
      );
      INSERT INTO event_requests (id, status, status_changed_at, scheduled_event_date, desired_event_date, created_at, updated_at) VALUES
        -- 1: completed by a person (audit log), later edited while completed
        (1, 'completed', NULL, '2026-03-04', NULL, '2026-01-01', '2026-04-01'),
        -- 2: auto-completed, summer (EDT): 12:05am Eastern on Jul 5 = 04:05 UTC
        (2, 'completed', NULL, '2026-07-04', NULL, '2026-05-01', '2026-08-01'),
        -- 3: only a desired date, winter (EST): 12:05am Eastern on Jan 11 = 05:05 UTC
        (3, 'completed', NULL, NULL, '2026-01-10', '2025-12-01', '2026-02-01'),
        -- 4: completed the evening of the event by the sheet sync: never after updated_at
        (4, 'completed', NULL, '2026-02-01', NULL, '2026-01-01', '2026-02-01 20:00'),
        -- 5: no audit entry, no date: left empty
        (5, 'completed', NULL, NULL, NULL, '2026-01-01', '2026-01-02'),
        -- 6: already has a value: untouched
        (6, 'completed', '2026-03-03 10:00', '2026-03-01', NULL, '2026-01-01', '2026-03-03'),
        -- 7: not completed: untouched
        (7, 'scheduled', NULL, '2026-03-01', NULL, '2026-01-01', '2026-01-02'),
        -- 8: imported after its event date: never before created_at
        (8, 'completed', NULL, '2026-05-01', NULL, '2026-06-01', NULL),
        -- 9: date after "now" with no updated_at: never in the future
        (9, 'completed', NULL, '2026-12-31', NULL, '2026-01-01', NULL);
      INSERT INTO audit_logs (action, table_name, record_id, old_data, new_data, "timestamp") VALUES
        ('EVENT_REQUEST_CHANGE', 'event_requests', '1', '{"status":"scheduled"}', '{"status":"completed"}', '2026-03-05 14:00'),
        ('EVENT_REQUEST_CHANGE', 'event_requests', '1', '{"status":"completed"}', '{"status":"completed","notes":"x"}', '2026-03-20 09:00'),
        ('EVENT_REQUEST_CHANGE', 'event_requests', '2', 'not json', 'also not json', '2026-07-06 10:00'),
        ('UPDATE', 'users', '3', '{"status":"active"}', '{"status":"completed"}', '2026-01-15 10:00');
    `);

    const now = new Date('2026-12-16T15:00:00Z');
    const plan = await planStatusChangedAtBackfill(query, now);
    assert.equal(plan.missing, 7);
    assert.equal(plan.noEvidence, 1);
    assert.deepEqual(
      plan.rows.map((r) => [r.id, r.source, r.value]),
      [
        [1, 'audit_log', '2026-03-05 14:00:00'],
        [2, 'event_date', '2026-07-05 04:05:00'],
        [3, 'event_date', '2026-01-11 05:05:00'],
        [4, 'event_date', '2026-02-01 20:00:00'],
        [8, 'event_date', '2026-06-01 00:00:00'],
        [9, 'event_date', '2026-12-16 15:00:00'],
      ],
    );

    // Someone completes #2 by hand between the plan and the apply: theirs is kept.
    await pg.exec(`UPDATE event_requests SET status_changed_at = '2026-12-16 14:00' WHERE id = 2`);
    const filled = await applyStatusChangedAtBackfill(query, plan.rows);
    // #2 isn't in the undo list, so an undo can't wipe the real value.
    assert.deepEqual(filled.map((r) => r.id), [1, 3, 4, 8, 9]);
    assert.equal(filled[0].value, '2026-03-05 14:00:00');

    const after = (await pg.query(`SELECT id, status_changed_at::text AS v FROM event_requests ORDER BY id`)).rows;
    assert.deepEqual(
      Object.fromEntries(after.map((r) => [r.id, r.v])),
      {
        1: '2026-03-05 14:00:00',
        2: '2026-12-16 14:00:00',
        3: '2026-01-11 05:05:00',
        4: '2026-02-01 20:00:00',
        5: null,
        6: '2026-03-03 10:00:00',
        7: null,
        8: '2026-06-01 00:00:00',
        9: '2026-12-16 15:00:00',
      },
    );

    // Running it again changes nothing.
    const again = await planStatusChangedAtBackfill(query, now);
    assert.equal(again.rows.length, 0);
    assert.deepEqual(await applyStatusChangedAtBackfill(query, again.rows), []);

    // Undo: #3 got a real status change since the backfill, so it's kept;
    // everything else the backfill wrote goes back to empty, and nothing else moves.
    await pg.exec(`UPDATE event_requests SET status_changed_at = '2026-12-16 14:30' WHERE id = 3`);
    assert.equal(await undoStatusChangedAtBackfill(query, filled), 4);
    const undone = (await pg.query(`SELECT id, status_changed_at::text AS v FROM event_requests ORDER BY id`)).rows;
    assert.deepEqual(
      Object.fromEntries(undone.map((r) => [r.id, r.v])),
      {
        1: null,
        2: '2026-12-16 14:00:00',
        3: '2026-12-16 14:30:00',
        4: null,
        5: null,
        6: '2026-03-03 10:00:00',
        7: null,
        8: null,
        9: null,
      },
    );
    // Undoing twice changes nothing.
    assert.equal(await undoStatusChangedAtBackfill(query, filled), 0);
  } finally {
    await pg.close();
  }
});
