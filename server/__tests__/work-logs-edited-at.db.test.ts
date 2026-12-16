/**
 * When a work log entry is marked "edited" (work_logs.edited_at).
 *
 * PUT /api/work-logs/:id sets edited_at inside its UPDATE, comparing the new
 * values with the row as it is when saved. It must:
 * - leave edited_at empty when nothing changed, including when the form
 *   re-sends the date at another time of the same Eastern day;
 * - set it when the hours, minutes, description or Eastern day change;
 * - keep the earlier edit time when a later save changes nothing.
 *
 * This is SQL, so it needs a real Postgres: set TEST_DATABASE_URL to a
 * throwaway database with the app's schema (for example a local Postgres after
 * `npm run db:push`). Without it these tests are skipped, so CI (no database)
 * does not run them.
 */

import express from 'express';
import request from 'supertest';

const TEST_DB = process.env.TEST_DATABASE_URL;
if (TEST_DB) {
  if (/\.neon\.(tech|build)/.test(TEST_DB)) {
    throw new Error('TEST_DATABASE_URL must be a throwaway database, not Neon');
  }
  process.env.DATABASE_URL = TEST_DB;
}

const USER = { id: 'edited-at-test-user', role: 'volunteer', isActive: true, permissions: ['WORK_LOGS_VIEW', 'WORK_LOGS_ADD', 'WORK_LOGS_EDIT_OWN'] };

// Signed-in user and the route's fresh permission re-check
jest.mock('../storage', () => ({
  storage: { getUser: jest.fn(async () => USER) },
}));

const describeWithDb = TEST_DB ? describe : describe.skip;

describeWithDb('work log edited time (real Postgres)', () => {
  // Loaded lazily so a skipped run never touches a database
  let app: express.Express;
  let db: any;
  let sql: any;
  const ids: number[] = [];

  // Noon Eastern, Mon Nov 30 2026; its Sun-Sat week starts Nov 29
  const base = { description: 'Sorted donations', hours: 2, minutes: 15, workDate: '2026-11-30T17:00:00.000Z' };
  const WEEK = '2026-11-29';

  beforeAll(async () => {
    ({ db } = await import('../db'));
    ({ sql } = await import('drizzle-orm'));
    const router = (await import('../routes/work-logs')).default;
    app = express();
    app.use(express.json());
    app.use((req: any, _res, next) => {
      req.user = USER;
      next();
    });
    app.use('/', router);
  });

  afterAll(async () => {
    if (ids.length) {
      await db.execute(sql`DELETE FROM work_logs WHERE id IN (${sql.join(ids.map((id) => sql`${id}`), sql`, `)})`);
    }
  });

  async function createEntry(): Promise<number> {
    const result: any = await db.execute(sql`
      INSERT INTO work_logs (user_id, description, hours, minutes, work_date)
      VALUES (${USER.id}, ${base.description}, ${base.hours}, ${base.minutes}, ${base.workDate}::timestamptz)
      RETURNING id`);
    const id = (result.rows ?? result)[0].id;
    ids.push(id);
    return id;
  }

  async function save(id: number, changes: Partial<typeof base> = {}) {
    const res = await request(app).put(`/${id}`).send({ ...base, ...changes });
    expect(res.status).toBe(200);
    return res;
  }

  async function editedAt(id: number): Promise<string | null> {
    const res = await request(app).get('/').query({ week: WEEK });
    expect(res.status).toBe(200);
    const log = res.body.data.find((l: any) => l.id === id);
    expect(log).toBeDefined();
    return log.editedAt ?? null;
  }

  const tick = () => new Promise((resolve) => setTimeout(resolve, 20));

  it('a new entry has no edited time', async () => {
    const id = await createEntry();
    expect(await editedAt(id)).toBeNull();
  });

  it('saving unchanged does not mark it edited, even at another time of the same Eastern day', async () => {
    const id = await createEntry();
    await save(id);
    // 10pm Eastern on Nov 30 is already Dec 1 in UTC: still the same day
    await save(id, { workDate: '2026-12-01T03:00:00.000Z' });
    expect(await editedAt(id)).toBeNull();
  });

  it.each([
    ['hours', { hours: 3 }],
    ['minutes', { minutes: 45 }],
    ['description', { description: 'Sorted donations and shelved' }],
    ['day', { workDate: '2026-12-01T17:00:00.000Z' }],
  ])('changing the %s marks it edited', async (_field, change) => {
    const id = await createEntry();
    const res = await save(id, change);
    expect(res.body.editedAt).toBeTruthy();
    // A change of day can move it out of WEEK only if it crosses Saturday;
    // Dec 1 is still in the week of Nov 29.
    expect(await editedAt(id)).toBeTruthy();
  });

  it('a later save with no changes keeps the earlier edit time; a real change moves it', async () => {
    const id = await createEntry();
    await save(id, { hours: 3 });
    const first = await editedAt(id);
    expect(first).toBeTruthy();

    await tick();
    await save(id, { hours: 3 });
    expect(await editedAt(id)).toBe(first);

    await tick();
    await save(id, { hours: 4 });
    const second = await editedAt(id);
    expect(new Date(second!).getTime()).toBeGreaterThan(new Date(first!).getTime());
  });
});
