/**
 * Pay runs: biweekly contractor pay runs built from work logs (hours only).
 *
 *   GET    /overview                    schedule, current/suggested period, open draft
 *   PUT    /schedule                    edit the pay schedule (app_settings)
 *   GET    /runs                        all runs, newest first
 *   POST   /runs                        start a draft run (or a catch-up run)
 *   GET    /runs/:id                    a run: its entries, plus (drafts) everything eligible
 *   PATCH  /runs/:id/entries            draft: add/remove entries
 *   DELETE /runs/:id                    discard a draft (its entries go back to outstanding)
 *   POST   /runs/:id/approve            draft -> approved (snapshot + lock); optionally send
 *   POST   /runs/:id/reopen             approved/sent, nothing paid yet -> draft
 *   POST   /runs/:id/send               email the report (summary + CSV); retry after a failure
 *   POST   /runs/:id/lines/:lineId      record one person's payment initiated / paid / issue
 *   POST   /runs/:id/confirm-all        record everyone not yet there as initiated or paid
 *   POST   /entries/:logId/hold         put an entry on hold (or clear it)
 *
 * Preparing and approving needs WORK_LOGS_TIMESHEETS; nobody can approve a
 * run that includes their own hours. Recording payments needs
 * WORK_LOGS_CONFIRM_PAYMENTS, or WORK_LOGS_TIMESHEETS plus a note saying
 * where the information came from (e.g. "per Noel's email"), so it works
 * even if the person cutting checks never logs in. Every step is written to
 * work_log_pay_events with who, when and the note. See docs/data-model.md.
 */
import { Router, type Request } from 'express';
import { z } from 'zod';
import { and, desc, eq, sql, type SQL } from 'drizzle-orm';
import {
  appSettings,
  workLogPayBatches,
  workLogPayEvents,
  workLogPayLines,
} from '@shared/schema';
import { PERMISSIONS } from '@shared/auth-utils';
import { getTodayString } from '@shared/date-utils';
import {
  groupLogsByPerson,
  isDayKey,
  isPeriodEnd,
  parsePaySchedule,
  PAY_SCHEDULE_SETTING_KEY,
  paySchedulesSchema,
  periodContaining,
  periodEndingOn,
  suggestedRunPeriod,
  type PayRunLog,
  type PaySchedule,
} from '@shared/work-log-pay';
import { db, executeRawSql } from '../db';
import { storage } from '../storage';
import { sendEmailWithResult } from '../services/email';
import { buildUserSender } from '../utils/user-sender';
import { buildPayRunEmail } from '../services/work-log-pay-email';
import { logger } from '../utils/production-safe-logger';

const router = Router();

// ---------------------------------------------------------------------------
// Access

function permissionsOf(req: Request): string[] {
  const p = (req as any).user?.permissions;
  return Array.isArray(p) ? p : [];
}
function isSuperAdmin(req: Request) {
  return (req as any).user?.role === 'super_admin';
}
function canPrepare(req: Request) {
  return isSuperAdmin(req) || permissionsOf(req).includes(PERMISSIONS.WORK_LOGS_TIMESHEETS);
}
function canConfirm(req: Request) {
  return (
    isSuperAdmin(req) || permissionsOf(req).includes(PERMISSIONS.WORK_LOGS_CONFIRM_PAYMENTS)
  );
}

router.use((req, res, next) => {
  if (!(req as any).user) return res.status(401).json({ error: 'Authentication required' });
  if (!canPrepare(req) && !canConfirm(req)) {
    return res.status(403).json({ error: 'Insufficient permissions for pay runs' });
  }
  next();
});

type EventAction =
  | 'created' | 'approved' | 'reopened' | 'report_sent' | 'report_failed'
  | 'initiated' | 'paid' | 'issue' | 'reset';

async function recordEvent(
  batchId: number,
  action: EventAction,
  who: { id: string | null; name: string | null },
  extra: { userId?: string | null; effectiveOn?: string | null; note?: string | null } = {}
) {
  await db.insert(workLogPayEvents).values({
    batchId,
    action,
    userId: extra.userId ?? null,
    effectiveOn: extra.effectiveOn ?? null,
    note: extra.note ?? null,
    actorId: who.id,
    actorName: who.name,
  });
}

function requirePrepare(req: Request, res: any): boolean {
  if (canPrepare(req)) return true;
  res.status(403).json({ error: 'Only payroll staff can do that' });
  return false;
}

async function actor(req: Request) {
  const id: string | undefined = (req as any).user?.id;
  const user = id ? await storage.getUser(id) : undefined;
  const name =
    [user?.firstName, user?.lastName].filter(Boolean).join(' ').trim() ||
    user?.displayName ||
    user?.email ||
    id ||
    null;
  return { id: id ?? null, name, user };
}

// ---------------------------------------------------------------------------
// Schedule

async function loadSchedule(): Promise<PaySchedule> {
  const [row] = await db
    .select({ value: appSettings.value })
    .from(appSettings)
    .where(eq(appSettings.key, PAY_SCHEDULE_SETTING_KEY));
  return parsePaySchedule(row?.value);
}

router.get('/overview', async (_req, res) => {
  try {
    const schedule = await loadSchedule();
    const today = getTodayString();
    const [latest] = await db
      .select({ periodEnd: workLogPayBatches.periodEnd })
      .from(workLogPayBatches)
      .where(eq(workLogPayBatches.isHistorical, false))
      .orderBy(desc(workLogPayBatches.periodEnd))
      .limit(1);
    const [draft] = await db
      .select({ id: workLogPayBatches.id })
      .from(workLogPayBatches)
      .where(eq(workLogPayBatches.status, 'draft'));
    const [{ outstanding }] = await executeRawSql<{ outstanding: number }>(sql`
      SELECT count(*)::int AS outstanding FROM work_logs WHERE pay_batch_id IS NULL
    `);
    res.json({
      today,
      schedule,
      currentPeriod: periodContaining(today, schedule),
      suggestedPeriod: suggestedRunPeriod(today, latest?.periodEnd ?? null, schedule),
      draftId: draft?.id ?? null,
      outstandingEntries: outstanding,
      canPrepare: canPrepare(_req),
      canConfirm: canConfirm(_req),
    });
  } catch (error) {
    logger.error('Error loading pay overview:', error);
    res.status(500).json({ error: 'Failed to load pay runs' });
  }
});

router.put('/schedule', async (req, res) => {
  if (!requirePrepare(req, res)) return;
  const parsed = paySchedulesSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid schedule' });
  }
  try {
    const value = JSON.stringify(parsed.data);
    await db
      .insert(appSettings)
      .values({
        key: PAY_SCHEDULE_SETTING_KEY,
        value,
        description: 'Contractor pay schedule (Work Log > Pay Runs)',
        updatedBy: (req as any).user?.id ?? null,
      })
      .onConflictDoUpdate({
        target: appSettings.key,
        set: { value, updatedAt: new Date(), updatedBy: (req as any).user?.id ?? null },
      });
    logger.log(`[PAY RUNS] Schedule updated by ${(req as any).user?.id}: ${value}`);
    res.json({ schedule: parsed.data });
  } catch (error) {
    logger.error('Error saving pay schedule:', error);
    res.status(500).json({ error: 'Failed to save the schedule' });
  }
});

// ---------------------------------------------------------------------------
// Loading runs

type LogRow = PayRunLog & { name: string; email: string | null };

/** Work logs matching `where` (l = work_logs), newest work date first. */
async function loadLogs(where: SQL): Promise<LogRow[]> {
  const rows = await executeRawSql<Record<string, any>>(sql`
    SELECT l.id,
           l.user_id AS "userId",
           l.description,
           (l.hours * 60 + l.minutes)::int AS minutes,
           to_char((l.work_date AT TIME ZONE 'America/New_York')::date, 'YYYY-MM-DD') AS "workDate",
           l.created_at AS "createdAt",
           l.pay_batch_id AS "payBatchId",
           l.pay_hold_note AS "payHoldNote",
           COALESCE(NULLIF(BTRIM(CONCAT_WS(' ', e.first_name, e.last_name)), ''), e.email) AS "enteredByName",
           COALESCE(
             NULLIF(BTRIM(CONCAT_WS(' ', u.first_name, u.last_name)), ''),
             NULLIF(BTRIM(u.display_name), ''),
             u.email,
             l.user_id
           ) AS name,
           COALESCE(NULLIF(BTRIM(u.preferred_email), ''), u.email) AS email
    FROM work_logs l
    JOIN users u ON u.id = l.user_id
    LEFT JOIN users e ON e.id = l.entered_by_id
    WHERE ${where}
    ORDER BY (l.work_date AT TIME ZONE 'America/New_York')::date DESC, l.id DESC
  `);
  return rows.map((r) => ({
    id: Number(r.id),
    userId: r.userId,
    description: r.description,
    minutes: Number(r.minutes),
    workDate: r.workDate,
    createdAt: r.createdAt ? new Date(r.createdAt).toISOString() : null,
    payBatchId: r.payBatchId == null ? null : Number(r.payBatchId),
    payHoldNote: r.payHoldNote ?? null,
    enteredByName: r.enteredByName ?? null,
    name: r.name,
    email: r.email ?? null,
  }));
}

function toPeople(rows: LogRow[]) {
  const people = new Map<string, { name: string; email: string | null }>();
  for (const r of rows) people.set(r.userId, { name: r.name, email: r.email });
  return groupLogsByPerson(
    rows.map(({ name: _n, email: _e, ...log }) => log),
    people
  );
}

/** The one-draft-at-a-time unique index fired (drizzle wraps the pg error). */
function isDuplicateDraft(error: any): boolean {
  const code = error?.code ?? error?.cause?.code;
  const text = `${error?.message ?? ''} ${error?.cause?.message ?? ''} ${error?.cause?.constraint ?? ''}`;
  return code === '23505' || text.includes('work_log_pay_batches_one_draft');
}

function parseId(raw: string): number | null {
  const id = Number(raw);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

async function getBatch(id: number) {
  const [batch] = await db.select().from(workLogPayBatches).where(eq(workLogPayBatches.id, id));
  return batch ?? null;
}

/** Entries a draft may hold: outstanding (or already in it), up to its period end. */
function draftCandidatesWhere(batchId: number, periodEnd: string): SQL {
  return sql`(l.pay_batch_id = ${batchId} OR l.pay_batch_id IS NULL)
    AND (l.work_date AT TIME ZONE 'America/New_York')::date <= ${periodEnd}::date`;
}

router.get('/runs', async (_req, res) => {
  try {
    const runs = await executeRawSql<Record<string, unknown>>(sql`
      SELECT b.id,
             to_char(b.period_start, 'YYYY-MM-DD') AS "periodStart",
             to_char(b.period_end, 'YYYY-MM-DD') AS "periodEnd",
             to_char(b.payday, 'YYYY-MM-DD') AS payday,
             to_char(b.funds_expected_on, 'YYYY-MM-DD') AS "fundsExpectedOn",
             b.status, b.is_historical AS "isHistorical", b.note,
             b.created_at AS "createdAt", b.created_by_name AS "createdByName",
             b.approved_at AS "approvedAt", b.approved_by_name AS "approvedByName",
             b.sent_at AS "sentAt", b.sent_to AS "sentTo",
             (SELECT count(*) FROM work_logs l WHERE l.pay_batch_id = b.id)::int AS "entryCount",
             (SELECT count(DISTINCT l.user_id) FROM work_logs l WHERE l.pay_batch_id = b.id)::int AS "peopleCount",
             (SELECT COALESCE(sum(l.hours * 60 + l.minutes), 0) FROM work_logs l WHERE l.pay_batch_id = b.id)::int AS minutes,
             (SELECT count(*) FROM work_log_pay_lines pl WHERE pl.batch_id = b.id AND pl.status = 'paid')::int AS "paidCount",
             (SELECT count(*) FROM work_log_pay_lines pl WHERE pl.batch_id = b.id AND pl.status = 'issue')::int AS "issueCount",
             (SELECT count(*) FROM work_log_pay_lines pl WHERE pl.batch_id = b.id AND pl.status = 'initiated')::int AS "initiatedCount",
             -- Latest delivery attempt, so a failed one stands out
             (SELECT json_build_object('action', e.action, 'at', e.created_at, 'note', e.note)
              FROM work_log_pay_events e
              WHERE e.batch_id = b.id AND e.action IN ('report_sent', 'report_failed')
              ORDER BY e.created_at DESC, e.id DESC LIMIT 1) AS "lastDelivery"
      FROM work_log_pay_batches b
      ORDER BY (b.status = 'draft') DESC, b.period_end DESC, b.id DESC
      LIMIT 200
    `);
    res.json({ runs });
  } catch (error) {
    logger.error('Error listing pay runs:', error);
    res.status(500).json({ error: 'Failed to load pay runs' });
  }
});

router.get('/runs/:id', async (req, res) => {
  const id = parseId(req.params.id);
  if (!id) return res.status(400).json({ error: 'Invalid pay run id' });
  try {
    const batch = await getBatch(id);
    if (!batch) return res.status(404).json({ error: 'Pay run not found' });
    const where =
      batch.status === 'draft'
        ? draftCandidatesWhere(id, batch.periodEnd)
        : sql`l.pay_batch_id = ${id}`;
    const people = toPeople(await loadLogs(where));
    const lines = await db
      .select()
      .from(workLogPayLines)
      .where(eq(workLogPayLines.batchId, id));
    const events = await db
      .select()
      .from(workLogPayEvents)
      .where(eq(workLogPayEvents.batchId, id))
      .orderBy(desc(workLogPayEvents.createdAt), desc(workLogPayEvents.id));
    res.json({
      run: batch,
      people,
      lines,
      events,
      // Draft only: people who logged nothing eligible still appear, at zero
      everyone:
        batch.status === 'draft'
          ? await executeRawSql<{ userId: string; name: string }>(sql`
              SELECT DISTINCT l.user_id AS "userId",
                     COALESCE(NULLIF(BTRIM(CONCAT_WS(' ', u.first_name, u.last_name)), ''),
                              NULLIF(BTRIM(u.display_name), ''), u.email, l.user_id) AS name
              FROM work_logs l JOIN users u ON u.id = l.user_id
              WHERE l.created_at > now() - interval '120 days' OR l.pay_batch_id IS NULL
            `)
          : [],
    });
  } catch (error) {
    logger.error('Error loading pay run:', error);
    res.status(500).json({ error: 'Failed to load pay run' });
  }
});

// ---------------------------------------------------------------------------
// Drafts

const createSchema = z.discriminatedUnion('kind', [
  // A regular run for one pay period; starts with every eligible entry selected.
  z.object({ kind: z.literal('regular'), periodEnd: z.string().refine(isDayKey) }),
  // One-time catch-up for pay made before the app tracked it: entries up to
  // `through` that were already paid on `paidOn`. Starts with nothing selected.
  z.object({
    kind: z.literal('catch_up'),
    through: z.string().refine(isDayKey),
    paidOn: z.string().refine(isDayKey),
  }),
]);

router.post('/runs', async (req, res) => {
  if (!requirePrepare(req, res)) return;
  const parsed = createSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid pay run' });
  try {
    const schedule = await loadSchedule();
    const who = await actor(req);
    let values: typeof workLogPayBatches.$inferInsert;
    if (parsed.data.kind === 'regular') {
      if (!isPeriodEnd(parsed.data.periodEnd, schedule)) {
        return res
          .status(400)
          .json({ error: "That date isn't the end of a pay period in the current schedule" });
      }
      const period = periodEndingOn(parsed.data.periodEnd, schedule);
      values = {
        periodStart: period.start,
        periodEnd: period.end,
        payday: period.payday,
        fundsExpectedOn: period.arrives,
        status: 'draft',
        isHistorical: false,
      };
    } else {
      const { through, paidOn } = parsed.data;
      values = {
        periodStart: periodEndingOn(through, schedule).start,
        periodEnd: through,
        payday: paidOn,
        fundsExpectedOn: paidOn,
        status: 'draft',
        isHistorical: true,
        note: 'Catch-up: hours already paid before pay runs were tracked in the app',
      };
    }
    let batchId: number;
    try {
      const [created] = await db
        .insert(workLogPayBatches)
        .values({ ...values, createdById: who.id, createdByName: who.name })
        .returning({ id: workLogPayBatches.id });
      batchId = created.id;
    } catch (error: any) {
      if (isDuplicateDraft(error)) {
        return res
          .status(409)
          .json({ error: 'There is already a draft pay run. Finish or discard it first.' });
      }
      throw error;
    }

    await recordEvent(batchId, 'created', who, {
      note: values.isHistorical ? `Catch-up through ${values.periodEnd}` : null,
    });
    let selected = 0;
    if (!values.isHistorical) {
      const added = await executeRawSql<{ id: number }>(sql`
        UPDATE work_logs l SET pay_batch_id = ${batchId}
        WHERE l.pay_batch_id IS NULL AND l.pay_hold_note IS NULL
          AND (l.work_date AT TIME ZONE 'America/New_York')::date <= ${values.periodEnd}::date
          AND EXISTS (SELECT 1 FROM users u WHERE u.id = l.user_id)
        RETURNING l.id
      `);
      selected = added.length;
    }
    logger.log(
      `[PAY RUNS] #${batchId} draft started by ${who.id} (${values.isHistorical ? 'catch-up' : 'regular'}), ${selected} entries selected`
    );
    res.status(201).json({ id: batchId, selected });
  } catch (error) {
    logger.error('Error starting pay run:', error);
    res.status(500).json({ error: 'Failed to start the pay run' });
  }
});

const entriesSchema = z.object({
  add: z.array(z.number().int().positive()).max(5000).default([]),
  remove: z.array(z.number().int().positive()).max(5000).default([]),
});

function idList(ids: number[]) {
  return sql.join(
    ids.map((id) => sql`${id}`),
    sql`, `
  );
}

router.patch('/runs/:id/entries', async (req, res) => {
  if (!requirePrepare(req, res)) return;
  const id = parseId(req.params.id);
  const parsed = entriesSchema.safeParse(req.body);
  if (!id || !parsed.success) return res.status(400).json({ error: 'Invalid request' });
  try {
    const batch = await getBatch(id);
    if (!batch) return res.status(404).json({ error: 'Pay run not found' });
    if (batch.status !== 'draft') {
      return res.status(409).json({ error: 'Only a draft pay run can be changed. Reopen it first.' });
    }
    let added = 0;
    let removed = 0;
    if (parsed.data.add.length) {
      // Each guard re-checks the run is still a draft, so an approval can't
      // race a change. pay_batch_id IS NULL keeps an entry out of two runs.
      const rows = await executeRawSql<{ id: number }>(sql`
        UPDATE work_logs l SET pay_batch_id = ${id}
        WHERE l.id IN (${idList(parsed.data.add)})
          AND l.pay_batch_id IS NULL AND l.pay_hold_note IS NULL
          AND (l.work_date AT TIME ZONE 'America/New_York')::date <= ${batch.periodEnd}::date
          AND EXISTS (SELECT 1 FROM users u WHERE u.id = l.user_id)
          AND EXISTS (SELECT 1 FROM work_log_pay_batches b WHERE b.id = ${id} AND b.status = 'draft')
        RETURNING l.id
      `);
      added = rows.length;
    }
    if (parsed.data.remove.length) {
      const rows = await executeRawSql<{ id: number }>(sql`
        UPDATE work_logs l SET pay_batch_id = NULL
        WHERE l.id IN (${idList(parsed.data.remove)}) AND l.pay_batch_id = ${id}
          AND EXISTS (SELECT 1 FROM work_log_pay_batches b WHERE b.id = ${id} AND b.status = 'draft')
        RETURNING l.id
      `);
      removed = rows.length;
    }
    res.json({ added, removed });
  } catch (error) {
    logger.error('Error changing pay run entries:', error);
    res.status(500).json({ error: 'Failed to update the pay run' });
  }
});

router.delete('/runs/:id', async (req, res) => {
  if (!requirePrepare(req, res)) return;
  const id = parseId(req.params.id);
  if (!id) return res.status(400).json({ error: 'Invalid pay run id' });
  try {
    const deleted = await db
      .delete(workLogPayBatches)
      .where(and(eq(workLogPayBatches.id, id), eq(workLogPayBatches.status, 'draft')))
      .returning({ id: workLogPayBatches.id });
    if (!deleted.length) {
      return res.status(409).json({ error: 'Only a draft pay run can be discarded' });
    }
    logger.log(`[PAY RUNS] #${id} draft discarded by ${(req as any).user?.id}`);
    res.status(204).send();
  } catch (error) {
    logger.error('Error discarding pay run:', error);
    res.status(500).json({ error: 'Failed to discard the pay run' });
  }
});

const holdSchema = z.object({ note: z.string().trim().max(1000).nullable() });

router.post('/entries/:logId/hold', async (req, res) => {
  if (!requirePrepare(req, res)) return;
  const logId = parseId(req.params.logId);
  const parsed = holdSchema.safeParse(req.body);
  if (!logId || !parsed.success) return res.status(400).json({ error: 'Invalid request' });
  const note = parsed.data.note || null;
  try {
    // Holding an entry takes it out of a draft run; locked entries can't be held.
    const rows = await executeRawSql<{ id: number }>(sql`
      UPDATE work_logs l
      SET pay_hold_note = ${note},
          pay_batch_id = CASE WHEN ${note}::text IS NOT NULL THEN NULL ELSE l.pay_batch_id END
      WHERE l.id = ${logId}
        AND (l.pay_batch_id IS NULL OR EXISTS (
          SELECT 1 FROM work_log_pay_batches b WHERE b.id = l.pay_batch_id AND b.status = 'draft'))
      RETURNING l.id
    `);
    if (!rows.length) {
      return res.status(409).json({ error: 'That entry is in an approved pay run and is locked' });
    }
    res.json({ success: true });
  } catch (error) {
    logger.error('Error holding work log:', error);
    res.status(500).json({ error: 'Failed to update the entry' });
  }
});

// ---------------------------------------------------------------------------
// Approve, reopen, send, confirm

const approveSchema = z.object({
  note: z.string().trim().max(2000).optional(),
  sendTo: z.array(z.string().trim().email()).max(5).default([]),
});

router.post('/runs/:id/approve', async (req, res) => {
  if (!requirePrepare(req, res)) return;
  const id = parseId(req.params.id);
  const parsed = approveSchema.safeParse(req.body ?? {});
  if (!id || !parsed.success) return res.status(400).json({ error: 'Invalid request' });
  try {
    const who = await actor(req);
    const batchBefore = await getBatch(id);
    if (!batchBefore) return res.status(404).json({ error: 'Pay run not found' });
    // Approvers may approve their own hours (TSP's call), but the audit trail
    // says so.
    let ownMinutes = 0;
    if (!batchBefore.isHistorical && who.id) {
      const [own] = await executeRawSql<{ m: number }>(sql`
        SELECT COALESCE(sum(hours * 60 + minutes), 0)::int AS m
        FROM work_logs WHERE pay_batch_id = ${id} AND user_id = ${who.id}
      `);
      ownMinutes = Number(own?.m) || 0;
    }
    // One statement: flip the run out of draft (only if it has entries) and
    // snapshot each person's hours. A catch-up run is recorded as paid on its
    // payday straight away.
    const [result] = await executeRawSql<{ updated: number; lines: number }>(sql`
      WITH b AS (
        UPDATE work_log_pay_batches
        SET status = CASE WHEN is_historical THEN 'paid' ELSE 'approved' END,
            approved_at = now(), approved_by_id = ${who.id}, approved_by_name = ${who.name},
            note = COALESCE(${parsed.data.note || null}, note)
        WHERE id = ${id} AND status = 'draft'
          AND EXISTS (SELECT 1 FROM work_logs WHERE pay_batch_id = ${id})
        RETURNING id, period_start, payday, is_historical
      ), lines AS (
        INSERT INTO work_log_pay_lines
          (batch_id, user_id, person_name, period_minutes, backlog_minutes, entry_count,
           status, initiated_on, paid_on)
        SELECT b.id, l.user_id,
               COALESCE(NULLIF(BTRIM(CONCAT_WS(' ', u.first_name, u.last_name)), ''),
                        NULLIF(BTRIM(u.display_name), ''), u.email, l.user_id),
               COALESCE(sum(l.hours * 60 + l.minutes) FILTER (
                 WHERE (l.work_date AT TIME ZONE 'America/New_York')::date >= b.period_start), 0),
               COALESCE(sum(l.hours * 60 + l.minutes) FILTER (
                 WHERE (l.work_date AT TIME ZONE 'America/New_York')::date < b.period_start), 0),
               count(*),
               CASE WHEN b.is_historical THEN 'paid' ELSE 'pending' END,
               CASE WHEN b.is_historical THEN b.payday END,
               CASE WHEN b.is_historical THEN b.payday END
        FROM b
        JOIN work_logs l ON l.pay_batch_id = b.id
        JOIN users u ON u.id = l.user_id
        GROUP BY b.id, b.period_start, b.payday, b.is_historical, l.user_id,
                 u.first_name, u.last_name, u.display_name, u.email
        RETURNING id
      )
      SELECT (SELECT count(*) FROM b)::int AS updated, (SELECT count(*) FROM lines)::int AS lines
    `);
    if (!result || Number(result.updated) === 0) {
      const batch = await getBatch(id);
      if (!batch) return res.status(404).json({ error: 'Pay run not found' });
      return res.status(409).json({
        error:
          batch.status !== 'draft'
            ? 'This pay run was already approved'
            : 'Select at least one entry before approving',
      });
    }
    logger.log(`[PAY RUNS] #${id} approved by ${who.id}: ${result.lines} people`);
    await recordEvent(id, 'approved', who, {
      note: batchBefore.isHistorical
        ? `Catch-up recorded as paid on ${batchBefore.payday}`
        : [
            ownMinutes
              ? `Includes the approver's own hours (${(ownMinutes / 60).toFixed(2)} h)`
              : null,
            parsed.data.note || null,
          ]
            .filter(Boolean)
            .join(' · ') || null,
    });

    let sent: { success: boolean; error?: string } | null = null;
    if (!batchBefore.isHistorical && parsed.data.sendTo.length) {
      try {
        sent = await sendRun(id, parsed.data.sendTo, req);
      } catch (error) {
        logger.error('Error sending pay run after approval:', error);
        sent = { success: false, error: 'The email could not be sent' };
      }
    }
    res.json({ success: true, lines: Number(result.lines), sent });
  } catch (error) {
    logger.error('Error approving pay run:', error);
    res.status(500).json({ error: 'Failed to approve the pay run' });
  }
});

router.post('/runs/:id/reopen', async (req, res) => {
  if (!requirePrepare(req, res)) return;
  const id = parseId(req.params.id);
  if (!id) return res.status(400).json({ error: 'Invalid pay run id' });
  try {
    const [result] = await executeRawSql<{ reopened: number }>(sql`
      WITH b AS (
        UPDATE work_log_pay_batches
        SET status = 'draft', approved_at = NULL, approved_by_id = NULL, approved_by_name = NULL
        WHERE id = ${id} AND status IN ('approved', 'sent') AND NOT is_historical
          AND NOT EXISTS (SELECT 1 FROM work_log_pay_lines
                          WHERE batch_id = ${id} AND status IN ('initiated', 'paid'))
        RETURNING id
      ), gone AS (
        DELETE FROM work_log_pay_lines WHERE batch_id IN (SELECT id FROM b) RETURNING id
      )
      SELECT (SELECT count(*) FROM b)::int AS reopened
    `);
    if (!result || Number(result.reopened) === 0) {
      return res.status(409).json({
        error:
          "Only an approved pay run with no payment initiated or paid yet can be reopened (and only if there's no other draft).",
      });
    }
    logger.log(`[PAY RUNS] #${id} reopened by ${(req as any).user?.id}`);
    await recordEvent(id, 'reopened', await actor(req));
    res.json({ success: true });
  } catch (error: any) {
    if (isDuplicateDraft(error)) {
      return res
        .status(409)
        .json({ error: 'There is already a draft pay run. Finish or discard it first.' });
    }
    logger.error('Error reopening pay run:', error);
    res.status(500).json({ error: 'Failed to reopen the pay run' });
  }
});

/**
 * Email the report. Each attempt is recorded (report_sent / report_failed), so
 * a failed delivery shows on the run and can be retried; the run itself is
 * never duplicated. A claim on the row stops two sends running at once, and
 * re-sending a report that was already delivered needs `resend`.
 */
async function sendRun(id: number, to: string[], req: Request, resend = false) {
  const batch = await getBatch(id);
  if (!batch || batch.status === 'draft') {
    return { success: false, status: 409, error: 'Approve the pay run before sending it' };
  }
  if (batch.isHistorical) {
    return { success: false, status: 409, error: 'Catch-up runs have no report to send' };
  }
  if (batch.sentAt && !resend) {
    return {
      success: false,
      status: 409,
      error: `This report was already delivered to ${batch.sentTo}. Choose "Send again" to send another copy.`,
    };
  }
  const [claim] = await executeRawSql<{ id: number }>(sql`
    UPDATE work_log_pay_batches SET send_claimed_at = now()
    WHERE id = ${id}
      AND (send_claimed_at IS NULL OR send_claimed_at < now() - interval '10 minutes')
    RETURNING id
  `);
  if (!claim) {
    return { success: false, status: 409, error: 'This report is being sent right now' };
  }
  const who = await actor(req);
  try {
    const people = toPeople(await loadLogs(sql`l.pay_batch_id = ${id}`));
    const email = buildPayRunEmail({ run: batch, arrives: batch.fundsExpectedOn, people });
    const sender = buildUserSender(who.user);
    const result = await sendEmailWithResult({
      to,
      from: sender.from,
      replyTo: sender.replyTo,
      cc: sender.senderCopyBcc,
      subject: email.subject,
      html: email.html,
      text: email.text,
      attachments: [
        {
          content: Buffer.from(email.csv, 'utf8').toString('base64'),
          filename: email.csvFilename,
          contentType: 'text/csv',
        },
      ],
      emailStream: 'operational',
      // Pay information: no monitoring copy to the admin inbox.
      adminCopy: false,
    });
    if (!result.success) {
      logger.error(`[PAY RUNS] Email for #${id} failed:`, result.error);
      await recordEvent(id, 'report_failed', who, {
        note: `To ${to.join(', ')}: ${result.error || 'unknown error'}`,
      });
      return { success: false, status: 502, error: result.error || 'The email could not be sent' };
    }
    await db
      .update(workLogPayBatches)
      .set({
        sentAt: new Date(),
        sentTo: to.join(', '),
        sentById: who.id,
        status: sql`CASE WHEN ${workLogPayBatches.status} = 'approved' THEN 'sent' ELSE ${workLogPayBatches.status} END`,
      })
      .where(eq(workLogPayBatches.id, id));
    await recordEvent(id, 'report_sent', who, { note: `To ${to.join(', ')}` });
    logger.log(`[PAY RUNS] #${id} sent to ${to.join(', ')} by ${who.id}`);
    return { success: true, status: 200 };
  } catch (error) {
    await recordEvent(id, 'report_failed', who, {
      note: `To ${to.join(', ')}: ${(error as Error)?.message || 'unexpected error'}`,
    }).catch(() => undefined);
    throw error;
  } finally {
    await db
      .update(workLogPayBatches)
      .set({ sendClaimedAt: null })
      .where(eq(workLogPayBatches.id, id));
  }
}

const sendSchema = z.object({
  to: z.array(z.string().trim().email()).min(1).max(5),
  resend: z.boolean().optional(),
});

router.post('/runs/:id/send', async (req, res) => {
  if (!requirePrepare(req, res)) return;
  const id = parseId(req.params.id);
  const parsed = sendSchema.safeParse(req.body);
  if (!id || !parsed.success) return res.status(400).json({ error: 'Enter valid email addresses' });
  try {
    const result = await sendRun(id, parsed.data.to, req, parsed.data.resend === true);
    if (!result.success) return res.status(result.status).json({ error: result.error });
    res.json({ success: true });
  } catch (error) {
    logger.error('Error sending pay run:', error);
    res.status(500).json({ error: 'Failed to send the pay run' });
  }
});

/** Recompute the run's status from its people: paid once everyone is paid,
 * initiated once everyone is initiated or paid, otherwise back to sent or
 * approved. */
async function syncBatchStatus(id: number) {
  await executeRawSql(sql`
    UPDATE work_log_pay_batches b
    SET status = CASE
      WHEN NOT EXISTS (SELECT 1 FROM work_log_pay_lines WHERE batch_id = b.id AND status <> 'paid')
        THEN 'paid'
      WHEN NOT EXISTS (SELECT 1 FROM work_log_pay_lines
                       WHERE batch_id = b.id AND status NOT IN ('initiated', 'paid'))
        THEN 'initiated'
      WHEN b.sent_at IS NOT NULL THEN 'sent'
      ELSE 'approved' END
    WHERE b.id = ${id} AND b.status <> 'draft' AND NOT b.is_historical
  `);
}

/** Who may record payments, and whether they must say where it came from. */
function paymentRecorder(req: Request, res: any, source: string | undefined) {
  if (canConfirm(req)) return true;
  if (!canPrepare(req)) {
    res.status(403).json({ error: 'Not allowed to record payments' });
    return false;
  }
  if (!source) {
    res.status(400).json({
      error: "Say where this came from (e.g. \"per Noel's email, Dec 20\") when recording a payment for someone else",
    });
    return false;
  }
  return true;
}

const lineSchema = z.object({
  status: z.enum(['initiated', 'paid', 'issue', 'pending']),
  // The actual date it was initiated / completed
  date: z.string().refine(isDayKey).optional(),
  note: z.string().trim().max(1000).optional(), // issue description
  source: z.string().trim().max(500).optional(), // e.g. "per Noel's email"
});

router.post('/runs/:id/lines/:lineId', async (req, res) => {
  const id = parseId(req.params.id);
  const lineId = parseId(req.params.lineId);
  const parsed = lineSchema.safeParse(req.body);
  if (!id || !lineId || !parsed.success) return res.status(400).json({ error: 'Invalid request' });
  const { status, date, note, source } = parsed.data;
  if (!paymentRecorder(req, res, source || undefined)) return;
  if ((status === 'initiated' || status === 'paid') && !date) {
    return res.status(400).json({ error: 'Enter the actual date' });
  }
  if (status === 'issue' && !note) return res.status(400).json({ error: 'Describe the issue' });
  try {
    const batch = await getBatch(id);
    if (!batch || batch.status === 'draft' || batch.isHistorical) {
      return res.status(409).json({ error: 'Payments can only be recorded on an approved pay run' });
    }
    const [line] = await db
      .select()
      .from(workLogPayLines)
      .where(and(eq(workLogPayLines.id, lineId), eq(workLogPayLines.batchId, id)));
    if (!line) return res.status(404).json({ error: 'Not found' });

    // Keep the actual dates already recorded: marking paid keeps the
    // initiation date (or uses the payment date when none was recorded);
    // flagging an issue keeps both. Only "reset" clears them.
    const set =
      status === 'initiated'
        ? { status, initiatedOn: date!, paidOn: null, issueNote: null }
        : status === 'paid'
          ? { status, paidOn: date!, initiatedOn: line.initiatedOn ?? date!, issueNote: null }
          : status === 'issue'
            ? { status, issueNote: note! }
            : { status, initiatedOn: null, paidOn: null, issueNote: null };
    await db.update(workLogPayLines).set(set).where(eq(workLogPayLines.id, lineId));
    await syncBatchStatus(id);
    const who = await actor(req);
    await recordEvent(id, status === 'pending' ? 'reset' : status, who, {
      userId: line.userId,
      effectiveOn: date ?? null,
      note: [status === 'issue' ? note : null, source ? `Source: ${source}` : null]
        .filter(Boolean)
        .join(' · ') || null,
    });
    logger.log(`[PAY RUNS] #${id} line ${lineId} -> ${status} by ${who.id}`);
    res.json({ success: true });
  } catch (error) {
    logger.error('Error recording payment:', error);
    res.status(500).json({ error: 'Failed to save' });
  }
});

const allSchema = z.object({
  status: z.enum(['initiated', 'paid']),
  date: z.string().refine(isDayKey),
  source: z.string().trim().max(500).optional(),
});

// Everyone not yet at `status` (and not flagged with an issue) moves to it.
router.post('/runs/:id/confirm-all', async (req, res) => {
  const id = parseId(req.params.id);
  const parsed = allSchema.safeParse(req.body);
  if (!id || !parsed.success) return res.status(400).json({ error: 'Enter the actual date' });
  const { status, date, source } = parsed.data;
  if (!paymentRecorder(req, res, source || undefined)) return;
  try {
    const batch = await getBatch(id);
    if (!batch || batch.status === 'draft' || batch.isHistorical) {
      return res.status(409).json({ error: 'Payments can only be recorded on an approved pay run' });
    }
    const rows = await executeRawSql<{ userId: string }>(
      status === 'initiated'
        ? sql`UPDATE work_log_pay_lines SET status = 'initiated', initiated_on = ${date}::date
              WHERE batch_id = ${id} AND status = 'pending' RETURNING user_id AS "userId"`
        : sql`UPDATE work_log_pay_lines
              SET status = 'paid', paid_on = ${date}::date, initiated_on = COALESCE(initiated_on, ${date}::date)
              WHERE batch_id = ${id} AND status IN ('pending', 'initiated') RETURNING user_id AS "userId"`
    );
    await syncBatchStatus(id);
    const who = await actor(req);
    for (const row of rows) {
      await recordEvent(id, status, who, {
        userId: row.userId,
        effectiveOn: date,
        note: source ? `Source: ${source}` : null,
      });
    }
    logger.log(`[PAY RUNS] #${id} ${rows.length} lines -> ${status} by ${who.id}`);
    res.json({ updated: rows.length });
  } catch (error) {
    logger.error('Error recording payments:', error);
    res.status(500).json({ error: 'Failed to save' });
  }
});

export default router;
