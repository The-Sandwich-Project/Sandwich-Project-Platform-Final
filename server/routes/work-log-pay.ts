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
 *   POST   /runs/:id/send               email the report (summary + CSV)
 *   POST   /runs/:id/lines/:lineId      confirm one person paid / flag an issue
 *   POST   /runs/:id/confirm-all        confirm everyone still pending as paid
 *   POST   /entries/:logId/hold         put an entry on hold (or clear it)
 *
 * Preparing and approving needs WORK_LOGS_TIMESHEETS; confirming payments
 * needs WORK_LOGS_CONFIRM_PAYMENTS; either can view. Super admins can do all.
 * Every step records who did it and when. See docs/data-model.md.
 */
import { Router, type Request } from 'express';
import { z } from 'zod';
import { and, desc, eq, sql, type SQL } from 'drizzle-orm';
import {
  appSettings,
  workLogPayBatches,
  workLogPayLines,
  workLogs,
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
             b.status, b.is_historical AS "isHistorical", b.note,
             b.created_at AS "createdAt", b.created_by_name AS "createdByName",
             b.approved_at AS "approvedAt", b.approved_by_name AS "approvedByName",
             b.sent_at AS "sentAt", b.sent_to AS "sentTo",
             (SELECT count(*) FROM work_logs l WHERE l.pay_batch_id = b.id)::int AS "entryCount",
             (SELECT count(DISTINCT l.user_id) FROM work_logs l WHERE l.pay_batch_id = b.id)::int AS "peopleCount",
             (SELECT COALESCE(sum(l.hours * 60 + l.minutes), 0) FROM work_logs l WHERE l.pay_batch_id = b.id)::int AS minutes,
             (SELECT count(*) FROM work_log_pay_lines pl WHERE pl.batch_id = b.id AND pl.status = 'paid')::int AS "paidCount",
             (SELECT count(*) FROM work_log_pay_lines pl WHERE pl.batch_id = b.id AND pl.status = 'issue')::int AS "issueCount"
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
    const schedule = await loadSchedule();
    const where =
      batch.status === 'draft'
        ? draftCandidatesWhere(id, batch.periodEnd)
        : sql`l.pay_batch_id = ${id}`;
    const people = toPeople(await loadLogs(where));
    const lines = await db
      .select()
      .from(workLogPayLines)
      .where(eq(workLogPayLines.batchId, id));
    res.json({
      run: batch,
      arrives: periodEndingOn(batch.periodEnd, schedule).arrives,
      people,
      lines,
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
        status: 'draft',
        isHistorical: false,
      };
    } else {
      const { through, paidOn } = parsed.data;
      values = {
        periodStart: periodEndingOn(through, schedule).start,
        periodEnd: through,
        payday: paidOn,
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
           status, paid_on, confirmed_at, confirmed_by_id, confirmed_by_name)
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
               CASE WHEN b.is_historical THEN now() END,
               CASE WHEN b.is_historical THEN ${who.id} END,
               CASE WHEN b.is_historical THEN ${who.name} END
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

    let sent: { success: boolean; error?: string } | null = null;
    const batch = await getBatch(id);
    if (batch && !batch.isHistorical && parsed.data.sendTo.length) {
      sent = await sendRun(id, parsed.data.sendTo, req);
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
        WHERE id = ${id} AND status IN ('approved', 'sent')
          AND NOT EXISTS (SELECT 1 FROM work_log_pay_lines WHERE batch_id = ${id} AND status = 'paid')
        RETURNING id
      ), gone AS (
        DELETE FROM work_log_pay_lines WHERE batch_id IN (SELECT id FROM b) RETURNING id
      )
      SELECT (SELECT count(*) FROM b)::int AS reopened
    `);
    if (!result || Number(result.reopened) === 0) {
      return res.status(409).json({
        error:
          "Only an approved pay run with nobody confirmed paid yet can be reopened (and only if there's no other draft).",
      });
    }
    logger.log(`[PAY RUNS] #${id} reopened by ${(req as any).user?.id}`);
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

async function sendRun(id: number, to: string[], req: Request) {
  const batch = await getBatch(id);
  if (!batch || batch.status === 'draft') {
    return { success: false, error: 'Approve the pay run before sending it' };
  }
  const schedule = await loadSchedule();
  const people = toPeople(await loadLogs(sql`l.pay_batch_id = ${id}`));
  const email = buildPayRunEmail({
    run: batch,
    arrives: periodEndingOn(batch.periodEnd, schedule).arrives,
    people,
  });
  const who = await actor(req);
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
    return { success: false, error: result.error || 'The email could not be sent' };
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
  logger.log(`[PAY RUNS] #${id} sent to ${to.join(', ')} by ${who.id}`);
  return { success: true };
}

const sendSchema = z.object({ to: z.array(z.string().trim().email()).min(1).max(5) });

router.post('/runs/:id/send', async (req, res) => {
  if (!requirePrepare(req, res)) return;
  const id = parseId(req.params.id);
  const parsed = sendSchema.safeParse(req.body);
  if (!id || !parsed.success) return res.status(400).json({ error: 'Enter valid email addresses' });
  try {
    const result = await sendRun(id, parsed.data.to, req);
    if (!result.success) return res.status(502).json({ error: result.error });
    res.json({ success: true });
  } catch (error) {
    logger.error('Error sending pay run:', error);
    res.status(500).json({ error: 'Failed to send the pay run' });
  }
});

/** After a confirmation: the run is paid once everyone is, and back to sent if not. */
async function syncBatchPaid(id: number) {
  await executeRawSql(sql`
    UPDATE work_log_pay_batches b
    SET status = CASE
      WHEN NOT EXISTS (SELECT 1 FROM work_log_pay_lines WHERE batch_id = b.id AND status <> 'paid')
        THEN 'paid'
      WHEN b.status = 'paid' THEN 'sent'
      ELSE b.status END
    WHERE b.id = ${id} AND b.status IN ('approved', 'sent', 'paid') AND NOT b.is_historical
  `);
}

const confirmSchema = z.object({
  status: z.enum(['paid', 'issue', 'pending']),
  paidOn: z.string().refine(isDayKey).optional(),
  note: z.string().trim().max(1000).optional(),
});

router.post('/runs/:id/lines/:lineId', async (req, res) => {
  if (!canConfirm(req) && !canPrepare(req)) return res.status(403).json({ error: 'Not allowed' });
  if (!canConfirm(req)) {
    return res.status(403).json({ error: 'Only someone who confirms payments can do that' });
  }
  const id = parseId(req.params.id);
  const lineId = parseId(req.params.lineId);
  const parsed = confirmSchema.safeParse(req.body);
  if (!id || !lineId || !parsed.success) return res.status(400).json({ error: 'Invalid request' });
  const { status, paidOn, note } = parsed.data;
  if (status === 'paid' && !paidOn) return res.status(400).json({ error: 'Enter the date it was paid' });
  if (status === 'issue' && !note) return res.status(400).json({ error: 'Describe the issue' });
  try {
    const batch = await getBatch(id);
    if (!batch || batch.status === 'draft' || batch.isHistorical) {
      return res.status(409).json({ error: 'Payments can only be confirmed on an approved pay run' });
    }
    const who = await actor(req);
    const updated = await db
      .update(workLogPayLines)
      .set({
        status,
        paidOn: status === 'paid' ? paidOn! : null,
        issueNote: status === 'issue' ? note! : null,
        confirmedAt: new Date(),
        confirmedById: who.id,
        confirmedByName: who.name,
      })
      .where(and(eq(workLogPayLines.id, lineId), eq(workLogPayLines.batchId, id)))
      .returning({ id: workLogPayLines.id });
    if (!updated.length) return res.status(404).json({ error: 'Not found' });
    await syncBatchPaid(id);
    logger.log(`[PAY RUNS] #${id} line ${lineId} -> ${status} by ${who.id}`);
    res.json({ success: true });
  } catch (error) {
    logger.error('Error confirming payment:', error);
    res.status(500).json({ error: 'Failed to save' });
  }
});

router.post('/runs/:id/confirm-all', async (req, res) => {
  if (!canConfirm(req)) {
    return res.status(403).json({ error: 'Only someone who confirms payments can do that' });
  }
  const id = parseId(req.params.id);
  const parsed = z.object({ paidOn: z.string().refine(isDayKey) }).safeParse(req.body);
  if (!id || !parsed.success) return res.status(400).json({ error: 'Enter the date it was paid' });
  try {
    const batch = await getBatch(id);
    if (!batch || batch.status === 'draft' || batch.isHistorical) {
      return res.status(409).json({ error: 'Payments can only be confirmed on an approved pay run' });
    }
    const who = await actor(req);
    const rows = await db
      .update(workLogPayLines)
      .set({
        status: 'paid',
        paidOn: parsed.data.paidOn,
        issueNote: null,
        confirmedAt: new Date(),
        confirmedById: who.id,
        confirmedByName: who.name,
      })
      .where(and(eq(workLogPayLines.batchId, id), eq(workLogPayLines.status, 'pending')))
      .returning({ id: workLogPayLines.id });
    await syncBatchPaid(id);
    logger.log(`[PAY RUNS] #${id} ${rows.length} pending lines confirmed paid by ${who.id}`);
    res.json({ confirmed: rows.length });
  } catch (error) {
    logger.error('Error confirming payments:', error);
    res.status(500).json({ error: 'Failed to save' });
  }
});

export default router;
