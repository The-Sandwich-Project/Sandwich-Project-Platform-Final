// Volunteer Hub signup/approval writes against a real Postgres (PGlite).
// npm run test:volunteer-hub-writes
const assert = require('node:assert/strict');
const path = require('node:path');
const { test } = require('node:test');
const { build } = require('esbuild');
const { PGlite } = require('@electric-sql/pglite');
const { drizzle } = require('drizzle-orm/pglite');

async function loadWrites() {
  const { outputFiles } = await build({
    entryPoints: ['server/services/volunteer-hub-writes.ts'],
    bundle: true,
    packages: 'external',
    platform: 'node',
    format: 'cjs',
    write: false,
    alias: { '@shared': path.resolve('shared') },
  });
  const mod = { exports: {} };
  new Function('require', 'module', 'exports', outputFiles[0].text)(require, mod, mod.exports);
  return mod.exports;
}

const signupRow = (eventId, userId, role) => ({
  eventRequestId: eventId,
  volunteerUserId: userId,
  volunteerName: userId,
  role,
  status: 'assigned',
});

test('signups and approvals save the signup and the event arrays together', async () => {
  const { createHubSignups, setHubSignupStatus } = await loadWrites();
  const pg = new PGlite();
  const queries = [];
  const db = drizzle(pg, { logger: { logQuery: (q) => queries.push(q.toLowerCase()) } });
  const arrays = async (id) =>
    (await pg.query(
      `SELECT assigned_driver_ids AS d, assigned_speaker_ids AS s, assigned_volunteer_ids AS v FROM event_requests WHERE id = $1`,
      [id],
    )).rows[0];
  const signupCount = async () => (await pg.query(`SELECT count(*)::int AS n FROM event_volunteers`)).rows[0].n;
  try {
    await pg.exec(`
      CREATE TABLE event_requests (
        id serial PRIMARY KEY,
        assigned_driver_ids text[], assigned_speaker_ids text[], assigned_volunteer_ids text[],
        tentative_driver_ids text[], tentative_speaker_ids text[], tentative_volunteer_ids text[],
        driver_details jsonb, speaker_details jsonb, volunteer_details jsonb
      );
      CREATE TABLE event_volunteers (
        id serial PRIMARY KEY, event_request_id integer NOT NULL, volunteer_user_id varchar,
        volunteer_name varchar, volunteer_email varchar, volunteer_phone varchar,
        role varchar NOT NULL, status varchar NOT NULL DEFAULT 'pending', notes text, assigned_by varchar,
        signed_up_at timestamp NOT NULL DEFAULT now(), confirmed_at timestamp, reminder_sent_at timestamp,
        email_reminder_1_sent_at timestamp, email_reminder_2_sent_at timestamp,
        sms_reminder_1_sent_at timestamp, sms_reminder_2_sent_at timestamp,
        created_at timestamp NOT NULL DEFAULT now(), updated_at timestamp NOT NULL DEFAULT now()
      );
      INSERT INTO event_requests (id, assigned_driver_ids, assigned_volunteer_ids, driver_details) VALUES
        (1, ARRAY['u-existing'], NULL, '{"u-existing": {"note": "brings cooler"}}'), (2, NULL, NULL, NULL), (3, NULL, NULL, NULL);
    `);

    // A coordinator assigns someone as driver + general: both rows, both arrays, no duplicates.
    const created = await db.transaction((tx) =>
      createHubSignups(tx, {
        eventId: 1, userId: 'u-1', roles: ['driver', 'general'], mirrorToEvent: true,
        rows: [signupRow(1, 'u-1', 'driver'), signupRow(1, 'u-1', 'general')],
      }),
    );
    assert.equal(created.length, 2);
    assert.deepEqual(await arrays(1), { d: ['u-existing', 'u-1'], s: null, v: ['u-1'] });
    // The event card reads driver_details: the new driver is added there, existing notes kept.
    // No volunteer map existed, so none is created (the card then reads the array).
    const maps = (await pg.query('SELECT driver_details d, volunteer_details v FROM event_requests WHERE id = 1')).rows[0];
    assert.deepEqual(maps, { d: { 'u-existing': { note: 'brings cooler' }, 'u-1': {} }, v: null });
    await db.transaction((tx) =>
      createHubSignups(tx, { eventId: 1, userId: 'u-1', roles: ['driver'], mirrorToEvent: true, rows: [signupRow(1, 'u-1', 'driver')] }),
    );
    assert.deepEqual((await arrays(1)).d, ['u-existing', 'u-1']);

    // The event row is locked before its arrays are read.
    assert.ok(queries.some((q) => q.includes('from "event_requests"') && q.includes('for update')));

    // A self-signup (pending) doesn't touch the event.
    await db.transaction((tx) =>
      createHubSignups(tx, { eventId: 2, userId: 'u-2', roles: ['driver'], mirrorToEvent: false, rows: [signupRow(2, 'u-2', 'driver')] }),
    );
    assert.deepEqual(await arrays(2), { d: null, s: null, v: null });

    // Approving a signup: the person lands in the array for their role and the status changes.
    const pending = (await pg.query(`SELECT id FROM event_volunteers WHERE event_request_id = 2`)).rows[0];
    const approved = await db.transaction((tx) =>
      setHubSignupStatus(tx, {
        signup: { id: pending.id, eventRequestId: 2, role: 'driver', volunteerUserId: 'u-2' },
        assign: true,
        values: { status: 'assigned' },
      }),
    );
    assert.equal(approved.status, 'assigned');
    assert.deepEqual((await arrays(2)).d, ['u-2']);

    // Event gone: null, and the signup is left as it was.
    const orphan = await db.transaction((tx) =>
      setHubSignupStatus(tx, {
        signup: { id: pending.id, eventRequestId: 999, role: 'driver', volunteerUserId: 'u-2' },
        assign: true,
        values: { status: 'declined' },
      }),
    );
    assert.equal(orphan, null);
    assert.equal((await pg.query(`SELECT status FROM event_volunteers WHERE id = $1`, [pending.id])).rows[0].status, 'assigned');

    // All or nothing: if mirroring into the event fails, the signup isn't saved either.
    await pg.exec(`
      CREATE FUNCTION fail_update() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'boom'; END $$;
      CREATE TRIGGER fail_update BEFORE UPDATE ON event_requests FOR EACH ROW EXECUTE FUNCTION fail_update();
    `);
    const before = await signupCount();
    await assert.rejects(
      db.transaction((tx) =>
        createHubSignups(tx, { eventId: 3, userId: 'u-3', roles: ['driver'], mirrorToEvent: true, rows: [signupRow(3, 'u-3', 'driver')] }),
      ),
      (e) => /boom/.test(`${e.message} ${e.cause?.message ?? ""}`),
    );
    assert.equal(await signupCount(), before);
    // ...and if saving the signup fails after the event was updated, the event update is undone.
    await pg.exec(`
      DROP TRIGGER fail_update ON event_requests;
      CREATE TRIGGER fail_update BEFORE UPDATE ON event_volunteers FOR EACH ROW EXECUTE FUNCTION fail_update();
    `);
    await assert.rejects(
      db.transaction((tx) =>
        setHubSignupStatus(tx, {
          signup: { id: pending.id, eventRequestId: 3, role: 'general', volunteerUserId: 'u-2' },
          assign: true,
          values: { status: 'confirmed' },
        }),
      ),
      (e) => /boom/.test(`${e.message} ${e.cause?.message ?? ""}`),
    );
    assert.deepEqual(await arrays(3), { d: null, s: null, v: null });
    assert.equal((await pg.query(`SELECT status FROM event_volunteers WHERE id = $1`, [pending.id])).rows[0].status, 'assigned');
  } finally {
    await pg.close();
  }
});

test('role changes and removals lock the event and save it with the signup', async () => {
  const { changeHubSignupRole, removeHubSignup } = await loadWrites();
  const pg = new PGlite();
  const queries = [];
  const db = drizzle(pg, { logger: { logQuery: (q) => queries.push(q.toLowerCase()) } });
  const row = async (id) =>
    (await pg.query(
      `SELECT assigned_driver_ids AS d, assigned_volunteer_ids AS v, driver_details AS dd, volunteer_details AS vd FROM event_requests WHERE id = $1`,
      [id],
    )).rows[0];
  const signup = async (id) => (await pg.query(`SELECT role, status FROM event_volunteers WHERE id = $1`, [id])).rows[0];
  try {
    await pg.exec(`
      CREATE TABLE event_requests (
        id serial PRIMARY KEY,
        assigned_driver_ids text[], assigned_speaker_ids text[], assigned_volunteer_ids text[],
        tentative_driver_ids text[], tentative_speaker_ids text[], tentative_volunteer_ids text[],
        driver_details jsonb, speaker_details jsonb, volunteer_details jsonb
      );
      CREATE TABLE event_volunteers (
        id serial PRIMARY KEY, event_request_id integer NOT NULL, volunteer_user_id varchar,
        volunteer_name varchar, volunteer_email varchar, volunteer_phone varchar,
        role varchar NOT NULL, status varchar NOT NULL DEFAULT 'pending', notes text, assigned_by varchar,
        signed_up_at timestamp NOT NULL DEFAULT now(), confirmed_at timestamp, reminder_sent_at timestamp,
        email_reminder_1_sent_at timestamp, email_reminder_2_sent_at timestamp,
        sms_reminder_1_sent_at timestamp, sms_reminder_2_sent_at timestamp,
        created_at timestamp NOT NULL DEFAULT now(), updated_at timestamp NOT NULL DEFAULT now()
      );
      INSERT INTO event_requests (id, assigned_driver_ids, assigned_volunteer_ids, driver_details, volunteer_details) VALUES
        (1, ARRAY['u-other', 'u-1'], ARRAY[]::text[],
         '{"u-other": {"note": "brings cooler"}, "u-1": {"note": "has van"}}', '{}');
      INSERT INTO event_volunteers (id, event_request_id, volunteer_user_id, role, status) VALUES
        (10, 1, 'u-1', 'driver', 'assigned'), (11, 1, 'u-2', 'general', 'pending');
    `);

    // Driver -> general: moved between arrays and maps; the other driver's notes are untouched.
    const changed = await db.transaction((tx) =>
      changeHubSignupRole(tx, {
        signup: { id: 10, eventRequestId: 1, status: 'assigned', volunteerUserId: 'u-1' },
        newRole: 'general',
        values: { role: 'general' },
      }),
    );
    assert.equal(changed.role, 'general');
    let ev = await row(1);
    assert.deepEqual(ev.d, ['u-other']);
    assert.deepEqual(ev.v, ['u-1']);
    assert.deepEqual(ev.dd, { 'u-other': { note: 'brings cooler' } });
    assert.ok(ev.vd['u-1'] !== undefined);
    assert.ok(queries.some((q) => q.includes('from "event_requests"') && q.includes('for update')));

    // A pending signup isn't on the event: only the signup changes.
    queries.length = 0;
    await db.transaction((tx) =>
      changeHubSignupRole(tx, {
        signup: { id: 11, eventRequestId: 1, status: 'pending', volunteerUserId: 'u-2' },
        newRole: 'driver',
        values: { role: 'driver' },
      }),
    );
    assert.equal((await signup(11)).role, 'driver');
    assert.deepEqual((await row(1)).d, ['u-other']);
    assert.ok(!queries.some((q) => q.startsWith('update "event_requests"')));

    // Removal: off the arrays and maps, signup declined, others untouched.
    const removed = await db.transaction((tx) =>
      removeHubSignup(tx, {
        signup: { id: 10, eventRequestId: 1, status: 'assigned', volunteerUserId: 'u-1' },
        values: { status: 'declined' },
      }),
    );
    assert.equal(removed.status, 'declined');
    ev = await row(1);
    assert.deepEqual(ev.v, []);
    assert.equal(ev.vd['u-1'], undefined);
    assert.deepEqual(ev.dd, { 'u-other': { note: 'brings cooler' } });

    // All or nothing: if the signup update fails, the event change is undone.
    await pg.exec(`
      UPDATE event_volunteers SET status = 'assigned', role = 'driver' WHERE id = 10;
      UPDATE event_requests SET assigned_driver_ids = ARRAY['u-other', 'u-1'] WHERE id = 1;
      CREATE FUNCTION fail_update() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'boom'; END $$;
      CREATE TRIGGER fail_update BEFORE UPDATE ON event_volunteers FOR EACH ROW EXECUTE FUNCTION fail_update();
    `);
    await assert.rejects(
      db.transaction((tx) =>
        removeHubSignup(tx, {
          signup: { id: 10, eventRequestId: 1, status: 'assigned', volunteerUserId: 'u-1' },
          values: { status: 'declined' },
        }),
      ),
      (e) => /boom/.test(`${e.message} ${e.cause?.message ?? ''}`),
    );
    assert.deepEqual((await row(1)).d, ['u-other', 'u-1']);
    assert.equal((await signup(10)).status, 'assigned');
  } finally {
    await pg.close();
  }
});
