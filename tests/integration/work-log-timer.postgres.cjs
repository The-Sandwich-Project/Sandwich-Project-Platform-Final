const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { test } = require('node:test');
const { build } = require('esbuild');
const express = require('express');
const request = require('supertest');
const { PGlite } = require('@electric-sql/pglite');
const { PgDialect } = require('drizzle-orm/pg-core');
const { drizzle } = require('drizzle-orm/pglite');

test('work timer excludes repeated pauses, saves while paused, and rejects stale controls', async () => {
  const postgres = new PGlite();
  const dialect = new PgDialect();
  const user = { id: 'timer-user', permissions: ['WORK_LOGS_ADD'] };
  try {
    await postgres.exec(`
      CREATE TABLE work_logs (
        id serial PRIMARY KEY, user_id varchar, description text, hours integer, minutes integer,
        work_date timestamptz, created_at timestamptz DEFAULT now(), status text,
        approved_by text, approved_at timestamp, visibility text, shared_with jsonb,
        department text, team_id text, pay_batch_id integer,
        excluded_from_payroll boolean NOT NULL DEFAULT false
      );
    `);
    for (const migration of ['20260909_add_work_log_timers.sql', '20261214_work_log_timer_pause.sql']) {
      await postgres.exec(readFileSync(`migrations/${migration}`, 'utf8'));
    }

    const fixture = {
      db: drizzle(postgres),
      executeRawSql: async (query) => {
        const { sql, params } = dialect.sqlToQuery(query);
        return (await postgres.query(sql, params)).rows;
      },
      storage: { getUser: async () => user },
      requirePermission: (permission) => (req, res, next) =>
        req.user?.permissions.includes(permission) ? next() : res.sendStatus(403),
      requireOwnershipPermission: () => (_req, _res, next) => next(),
    };
    // Mount the production router with an isolated PostgreSQL instance and a test user.
    const { outputFiles } = await build({
      entryPoints: ['server/routes/work-logs.ts'],
      bundle: true,
      packages: 'external',
      platform: 'node',
      format: 'cjs',
      write: false,
      plugins: [{
        name: 'timer-route-fixture',
        setup(builder) {
          builder.onResolve({ filter: /^\.\.\/(db|storage|middleware\/auth)$/ }, ({ path }) => ({ path, external: true }));
        },
      }],
    });
    const routeModule = { exports: {} };
    const requireFixture = (id) => ['../db', '../storage', '../middleware/auth'].includes(id) ? fixture : require(id);
    new Function('require', 'module', 'exports', outputFiles[0].text)(requireFixture, routeModule, routeModule.exports);
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => { req.user = user; next(); });
    app.use('/api/work-logs', routeModule.exports.default);
    const client = request(app);
    const timerPath = '/api/work-logs/timer';

    const started = await client.post(`${timerPath}/start`).send({ description: 'Current work' }).expect(201);
    const timerId = started.body.timer.id;
    await postgres.exec("UPDATE work_log_timers SET started_at = clock_timestamp() - interval '35 minutes'");

    for (const action of ['pause', 'resume', 'stop']) {
      await client.post(`${timerPath}/${action}`).send({ timerId: timerId + 1 })
        .expect(action === 'stop' ? 404 : 409);
    }
    await client.delete(timerPath).send({ timerId: timerId + 1 }).expect(409);

    for (const breakLength of ['40 minutes', '50 minutes']) {
      await client.post(`${timerPath}/pause`).send({ timerId }).expect(200);
      await postgres.query(
        'UPDATE work_log_timers SET started_at = started_at - $1::interval, paused_at = paused_at - $1::interval',
        [breakLength]
      );
      await client.post(`${timerPath}/resume`).send({ timerId }).expect(200);
    }

    await client.post(`${timerPath}/pause`).send({ timerId }).expect(200);
    await postgres.exec(`
      UPDATE work_log_timers SET started_at = started_at - interval '30 minutes',
        paused_at = paused_at - interval '30 minutes';
    `);
    const saved = await client.post(`${timerPath}/stop`).send({ timerId }).expect(201);
    assert.deepEqual([saved.body.log.description, saved.body.log.hours, saved.body.log.minutes], ['Current work', 0, 35]);
    assert.equal((await client.get(timerPath).expect(200)).body.timer, null);
    assert.equal((await postgres.query('SELECT id FROM work_logs')).rows.length, 1);
  } finally {
    await postgres.close();
  }
});
