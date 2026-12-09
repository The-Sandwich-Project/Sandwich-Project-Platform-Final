/**
 * Pay runs: biweekly contractor pay runs built from work logs (hours only).
 *
 *   GET    /overview                    schedule, current/suggested period, open draft
 *   PUT    /schedule                    edit the pay schedule (app_settings)
 *   GET    /runs                        all runs, newest first
 *   POST   /runs                        start a draft run (or a catch-up run)
 *   GET    /runs/:id                    a run: its entries, plus (drafts) everything eligible
 *   PATCH  /runs/:id/entries            draft: add/remove entries
 *   DELETE /runs/:id                    discard a draft, or undo a paid-before-the-app record
 *                                       (its entries go back to not paid)
 *   POST   /mark-paid                   mark chosen entries paid on a date (before the app), one step
 *   POST   /runs/:id/approve            draft -> approved (snapshot + lock); optionally send
 *   POST   /runs/:id/reopen             approved/sent, nothing paid yet -> draft
 *   POST   /runs/:id/send               email the report (summary + CSV); retry after a failure
 *   POST   /runs/:id/lines/:lineId      record one person's payment initiated / paid / issue
 *   POST   /runs/:id/confirm-all        record everyone not yet there as initiated or paid
 *   POST   /entries/:logId/hold         put an entry on hold (or clear it)
 *
 * Preparing and approving needs WORK_LOGS_TIMESHEETS; approvers may approve
 * their own hours (the audit trail notes it). Recording payments needs
 * WORK_LOGS_CONFIRM_PAYMENTS, or WORK_LOGS_TIMESHEETS plus a note saying
 * where the information came from (e.g. "per Noel's email"), so it works
 * even if the person cutting checks never logs in. Every step is written to
 * work_log_pay_events with who, when and the note. See docs/data-model.md.
 *
 * Concurrency (Neon's HTTP driver has no transactions, so each step is one
 * statement): anything that changes a draft's entries first updates the run's
 * row while checking it's still a draft (lockDraft). Approval flips that row
 * out of draft first and snapshots in a second statement, so no entry change
 * can land between the two. Payment records likewise update the run row,
 * setting payment_recorded_at, which reopen checks on the same row.
 */
import { randomUUID } from 'node:crypto';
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
    return res.status(403).json({ error: 'Insufficient permissions for payroll' });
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
  extra: {
    userId?: string | null;
    effectiveOn?: string | null;
    note?: string | null;
    recipient?: string | null;
  } = {}
) {
  await db.insert(workLogPayEvents).values({
    batchId,
    action,
    userId: extra.userId ?? null,
    effectiveOn: extra.effectiveOn ?? null,
    note: extra.note ?? null,
    recipient: extra.recipient ?? null,
    actorId: who.id,
    actorName: who.name,
  });
}

/** SQL for inserting one audit event, for use inside a CTE. */
function eventValues(
  batchId: number | SQL,
  action: EventAction,
  who: { id: string | null; name: string | null },
  extra: { userId?: SQL | string | null; effectiveOn?: string | null; note?: string | null } = {}
): SQL {
  const userId =
    extra.userId == null ? sql`NULL::varchar` : typeof extra.userId === 'string' ? sql`${extra.userId}` : extra.userId;
  return sql`${batchId}, ${action}, ${userId}, ${extra.effectiveOn ?? null}::date,
             ${extra.note ?? null}::text, ${who.id}::varchar, ${who.name}::text`;
}

/**
 * CTE that locks a draft run's row (and re-checks it's still a draft when the
 * lock is granted). Statements that change a draft's entries join on it.
 */
/**
 * True once an approval's snapshot is committed: the run has payment lines.
 * Between approval's two steps the run is already `approved` but has no lines
 * yet; sending the report or recording payments must wait until then.
 */
function snapshotReady(batchId: SQL | number): SQL {
  return sql`EXISTS (SELECT 1 FROM work_log_pay_lines sl WHERE sl.batch_id = ${batchId})`;
}

/**
 * An approval that stopped between its two steps (a restart or a failed
 * statement): the run left draft over two minutes ago but its snapshot never
 * committed. Nothing could have been sent or paid on it (both need the
 * snapshot), so approving again finishes it, and it can be reopened.
 * `r` is the work_log_pay_batches alias.
 */
const STALLED_APPROVAL = sql`(r.status IN ('approved', 'paid')
  AND NOT EXISTS (SELECT 1 FROM work_log_pay_lines sl WHERE sl.batch_id = r.id)
  AND r.approved_at < now() - interval '2 minutes')`;

function lockDraft(batchId: number): SQL {
  return sql`lk AS (
    UPDATE work_log_pay_batches SET status = status
    WHERE id = ${batchId} AND status = 'draft'
    RETURNING id, period_end, user_id
  )`;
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

/** `?userId=` from a query string, or null. */
function personParam(req: Request): string | null {
  const v = req.query.userId;
  return typeof v === 'string' && v.trim() ? v.trim() : null;
}

// Payroll runs per person: ?userId= gives that person's suggested period,
// open draft and outstanding entries. Always includes `people`: everyone with
// outstanding hours or an open draft, for the "Everyone" view.
router.get('/overview', async (req, res) => {
  try {
    const schedule = await loadSchedule();
    const today = getTodayString();
    const userId = personParam(req);
    const [latest] = userId
      ? await executeRawSql<{ periodEnd: string }>(sql`
          SELECT to_char(period_end, 'YYYY-MM-DD') AS "periodEnd" FROM work_log_pay_batches
          WHERE NOT is_historical AND status <> 'draft'
            AND (user_id = ${userId}
                 -- An older "everyone" run counts only if it had this person's hours
                 OR (user_id IS NULL AND EXISTS (SELECT 1 FROM work_logs l
                                                 WHERE l.pay_batch_id = work_log_pay_batches.id
                                                   AND l.user_id = ${userId})))
          ORDER BY period_end DESC LIMIT 1
        `)
      : [];
    const [draft] = userId
      ? await executeRawSql<{ id: number }>(sql`
          SELECT id FROM work_log_pay_batches WHERE status = 'draft' AND user_id = ${userId} LIMIT 1
        `)
      : [];
    const [{ outstanding }] = await executeRawSql<{ outstanding: number }>(sql`
      SELECT count(*)::int AS outstanding FROM work_logs
      WHERE pay_batch_id IS NULL AND (${userId}::varchar IS NULL OR user_id = ${userId})
    `);
    // Everyone view. "Unpaid" means not paid yet, wherever the hours are:
    // not in payroll yet, in payroll being prepared, or approved but not
    // marked paid. "Paid through" is the latest period with this person
    // marked paid (older everyone runs included).
    const people = canPrepare(req)
      ? await executeRawSql<{
          userId: string;
          name: string;
          unpaidMinutes: number;
          awaitingPaymentMinutes: number;
          onHold: number;
          draftId: number | null;
          lastPaidThrough: string | null;
        }>(sql`
          SELECT u.id AS "userId", ${PERSON_NAME} AS name,
                 COALESCE(sum(l.hours * 60 + l.minutes) FILTER (WHERE
                   (l.pay_batch_id IS NULL AND l.pay_hold_note IS NULL)
                   OR b.status = 'draft'
                   OR (b.status <> 'draft' AND COALESCE(pl.status, 'pending') <> 'paid')), 0)::int
                   AS "unpaidMinutes",
                 COALESCE(sum(l.hours * 60 + l.minutes) FILTER (WHERE
                   b.status <> 'draft' AND COALESCE(pl.status, 'pending') <> 'paid'), 0)::int
                   AS "awaitingPaymentMinutes",
                 count(l.id) FILTER (WHERE l.pay_batch_id IS NULL AND l.pay_hold_note IS NOT NULL)::int
                   AS "onHold",
                 (SELECT d.id FROM work_log_pay_batches d
                  WHERE d.user_id = u.id AND d.status = 'draft' LIMIT 1) AS "draftId",
                 (SELECT to_char(max(pb.period_end), 'YYYY-MM-DD')
                  FROM work_log_pay_lines pp JOIN work_log_pay_batches pb ON pb.id = pp.batch_id
                  WHERE pp.user_id = u.id AND pp.status = 'paid') AS "lastPaidThrough"
          FROM users u
          -- LEFT: someone with payroll in progress stays listed even if
          -- their entries were all deleted, so the draft can be finished
          LEFT JOIN work_logs l ON l.user_id = u.id
          LEFT JOIN work_log_pay_batches b ON b.id = l.pay_batch_id
          LEFT JOIN work_log_pay_lines pl ON pl.batch_id = l.pay_batch_id AND pl.user_id = l.user_id
          WHERE l.id IS NOT NULL
             OR EXISTS (SELECT 1 FROM work_log_pay_batches d WHERE d.user_id = u.id AND d.status = 'draft')
          GROUP BY u.id, u.first_name, u.last_name, u.display_name, u.email
          HAVING count(l.id) FILTER (WHERE
                   l.pay_batch_id IS NULL
                   OR b.status = 'draft'
                   OR (b.status <> 'draft' AND COALESCE(pl.status, 'pending') <> 'paid')) > 0
              OR EXISTS (SELECT 1 FROM work_log_pay_batches d WHERE d.user_id = u.id AND d.status = 'draft')
          ORDER BY 2
        `)
      : [];
    res.json({
      today,
      schedule,
      currentPeriod: periodContaining(today, schedule),
      suggestedPeriod: suggestedRunPeriod(today, latest?.periodEnd ?? null, schedule),
      draftId: draft?.id ?? null,
      // A draft from before payroll went per person (covers everyone), so it
      // can still be finished from the Everyone view
      legacyDraftId: canPrepare(req)
        ? ((
            await executeRawSql<{ id: number }>(sql`
              SELECT id FROM work_log_pay_batches WHERE status = 'draft' AND user_id IS NULL LIMIT 1
            `)
          )[0]?.id ?? null)
        : null,
      outstandingEntries: outstanding,
      // One person: their unpaid entries (not in any payroll yet, holds
      // included), newest first, so they can be checked before preparing
      unpaidLogs:
        userId && canPrepare(req)
          ? (await loadLogs(sql`l.user_id = ${userId} AND l.pay_batch_id IS NULL`)).map(
              ({ name: _n, email: _e, ...log }) => log
            )
          : [],
      people,
      canPrepare: canPrepare(req),
      canConfirm: canConfirm(req),
    });
  } catch (error) {
    logger.error('Error loading pay overview:', error);
    res.status(500).json({ error: 'Failed to load payroll' });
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

/**
 * SQL (one column, json array) listing the recipients of run `batchId`'s
 * current report whose latest delivery attempt failed: attempts since the
 * latest approval, latest per address. A later success for someone else
 * doesn't hide them, and an ad-hoc address typed in at approval stays here
 * until it's delivered (or the run is reopened and approved again).
 */
function undeliveredSql(batchId: SQL | number): SQL {
  return sql`(SELECT COALESCE(json_agg(json_build_object(
                'recipient', d.recipient, 'at', d.created_at, 'error', d.note)
                ORDER BY d.recipient), '[]'::json)
              FROM (
                SELECT DISTINCT ON (lower(e.recipient)) e.recipient, e.action, e.created_at, e.note,
                       bool_or(e.action = 'report_sent') OVER (PARTITION BY lower(e.recipient)) AS delivered
                FROM work_log_pay_events e
                WHERE e.batch_id = ${batchId} AND e.recipient IS NOT NULL
                  AND e.action IN ('report_sent', 'report_failed')
                  AND e.id > ${latestApprovalId(batchId)}
                ORDER BY lower(e.recipient), e.id DESC
              ) d
              -- Someone who already got this report isn't "missing" because a
              -- later "send again" to them failed.
              WHERE d.action = 'report_failed' AND NOT d.delivered)`;
}

/** SQL: id of the run's latest approval event (0 if none). */
function latestApprovalId(batchId: SQL | number): SQL {
  return sql`COALESCE((SELECT max(a.id) FROM work_log_pay_events a
                       WHERE a.batch_id = ${batchId} AND a.action = 'approved'), 0)`;
}

/** Entries a draft may hold: what's in it, plus the run's person's
 * outstanding entries up to its period end (everyone's, for a run made
 * before payroll went per person). */
function draftCandidatesWhere(batchId: number, periodEnd: string, userId: string | null): SQL {
  return sql`(l.pay_batch_id = ${batchId} OR (l.pay_batch_id IS NULL
    AND (${userId}::varchar IS NULL OR l.user_id = ${userId})
    AND (l.work_date AT TIME ZONE 'America/New_York')::date <= ${periodEnd}::date))`;
}

/** SQL: a user's display name (u = users). */
const PERSON_NAME = sql`COALESCE(NULLIF(BTRIM(CONCAT_WS(' ', u.first_name, u.last_name)), ''),
  NULLIF(BTRIM(u.display_name), ''), u.email, u.id)`;

router.get('/runs', async (_req, res) => {
  // Drafts (unapproved hours and notes) are for payroll staff only.
  const draftsVisible = canPrepare(_req);
  const userId = personParam(_req);
  try {
    const runs = await executeRawSql<Record<string, unknown>>(sql`
      SELECT b.id,
             b.user_id AS "userId",
             (SELECT ${PERSON_NAME} FROM users u WHERE u.id = b.user_id) AS "personName",
             to_char(b.period_start, 'YYYY-MM-DD') AS "periodStart",
             to_char(b.period_end, 'YYYY-MM-DD') AS "periodEnd",
             to_char(b.payday, 'YYYY-MM-DD') AS payday,
             to_char(b.funds_expected_on, 'YYYY-MM-DD') AS "fundsExpectedOn",
             b.status, b.is_historical AS "isHistorical", b.note,
             b.created_at AS "createdAt", b.created_by_name AS "createdByName",
             b.approved_at AS "approvedAt", b.approved_by_name AS "approvedByName",
             b.sent_at AS "sentAt", b.sent_to AS "sentTo",
             (SELECT count(*) FROM work_logs l WHERE l.pay_batch_id = b.id)::int AS "entryCount",
             -- The work its entries actually cover (older catch-up runs stored
             -- a cutoff, not the span)
             (SELECT to_char(min((l.work_date AT TIME ZONE 'America/New_York')::date), 'YYYY-MM-DD')
              FROM work_logs l WHERE l.pay_batch_id = b.id) AS "workFrom",
             (SELECT to_char(max((l.work_date AT TIME ZONE 'America/New_York')::date), 'YYYY-MM-DD')
              FROM work_logs l WHERE l.pay_batch_id = b.id) AS "workTo",
             (SELECT count(DISTINCT l.user_id) FROM work_logs l WHERE l.pay_batch_id = b.id)::int AS "peopleCount",
             (SELECT COALESCE(sum(l.hours * 60 + l.minutes), 0) FROM work_logs l WHERE l.pay_batch_id = b.id)::int AS minutes,
             (SELECT count(*) FROM work_log_pay_lines pl WHERE pl.batch_id = b.id AND pl.status = 'paid')::int AS "paidCount",
             (SELECT count(*) FROM work_log_pay_lines pl WHERE pl.batch_id = b.id AND pl.status = 'issue')::int AS "issueCount",
             (SELECT count(*) FROM work_log_pay_lines pl WHERE pl.batch_id = b.id AND pl.status = 'initiated')::int AS "initiatedCount",
             -- Recipients still missing the current report, so a failure stands out
             ${undeliveredSql(sql`b.id`)} AS undelivered
      FROM work_log_pay_batches b
      WHERE (${draftsVisible}::boolean OR b.status <> 'draft')
        -- One person's runs (plus older runs that covered everyone they're in)
        AND (${userId}::varchar IS NULL OR b.user_id = ${userId}
             OR (b.user_id IS NULL AND EXISTS (SELECT 1 FROM work_logs l
                                               WHERE l.pay_batch_id = b.id AND l.user_id = ${userId})))
      ORDER BY (b.status = 'draft') DESC, b.period_end DESC, b.id DESC
      LIMIT 200
    `);
    res.json({ runs });
  } catch (error) {
    logger.error('Error listing pay runs:', error);
    res.status(500).json({ error: 'Failed to load payroll' });
  }
});

router.get('/runs/:id', async (req, res) => {
  const id = parseId(req.params.id);
  if (!id) return res.status(400).json({ error: 'Invalid payroll id' });
  try {
    const batch = await getBatch(id);
    if (!batch) return res.status(404).json({ error: 'Payroll not found' });
    // A draft lists everyone's outstanding and held hours: payroll staff only.
    if (batch.status === 'draft' && !requirePrepare(req, res)) return;
    const where =
      batch.status === 'draft'
        ? draftCandidatesWhere(id, batch.periodEnd, batch.userId ?? null)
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
    const [{ undelivered }] = await executeRawSql<{ undelivered: unknown }>(
      sql`SELECT ${undeliveredSql(id)} AS undelivered`
    );
    res.json({
      run: batch,
      people,
      lines,
      events,
      undelivered: typeof undelivered === 'string' ? JSON.parse(undelivered) : undelivered ?? [],
      // Draft only: people who logged nothing eligible still appear, at zero
      everyone:
        batch.status === 'draft' && batch.userId
          ? await executeRawSql<{ userId: string; name: string }>(sql`
              SELECT u.id AS "userId", ${PERSON_NAME} AS name FROM users u WHERE u.id = ${batch.userId}
            `)
          : batch.status === 'draft'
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
    res.status(500).json({ error: 'Failed to load payroll' });
  }
});

// ---------------------------------------------------------------------------
// Drafts

const createSchema = z.discriminatedUnion('kind', [
  // A regular run for one person and one pay period; starts with every
  // eligible entry of theirs selected.
  z.object({
    kind: z.literal('regular'),
    userId: z.string().min(1),
    periodEnd: z.string().refine(isDayKey),
  }),
  // One-time catch-up for pay made before the app tracked it: entries up to
  // `through` that were already paid on `paidOn`. Starts with nothing selected.
  z.object({
    kind: z.literal('catch_up'),
    userId: z.string().min(1),
    through: z.string().refine(isDayKey),
    paidOn: z.string().refine(isDayKey),
  }),
]);

router.post('/runs', async (req, res) => {
  if (!requirePrepare(req, res)) return;
  const parsed = createSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid payroll request' });
  try {
    const schedule = await loadSchedule();
    const who = await actor(req);
    const person = await storage.getUser(parsed.data.userId);
    if (!person) return res.status(400).json({ error: 'That person was not found' });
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
        userId: parsed.data.userId,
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
        userId: parsed.data.userId,
        note: 'Hours already paid before payroll was tracked in the app',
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
          .json({ error: 'This person already has payroll in progress. Finish or discard it first.' });
      }
      throw error;
    }

    await recordEvent(batchId, 'created', who, {
      note: values.isHistorical ? `Catch-up through ${values.periodEnd}` : null,
    });
    let selected = 0;
    if (!values.isHistorical) {
      // The new draft is already visible to others, so this takes the same
      // draft lock as any other entry change: an approval can't snapshot
      // while entries are still being added.
      const added = await executeRawSql<{ id: number }>(sql`
        WITH ${lockDraft(batchId)}
        UPDATE work_logs l SET pay_batch_id = ${batchId}
        WHERE l.pay_batch_id IS NULL AND l.pay_hold_note IS NULL
          AND l.user_id = ${parsed.data.userId}
          AND (l.work_date AT TIME ZONE 'America/New_York')::date <= ${values.periodEnd}::date
          AND EXISTS (SELECT 1 FROM users u WHERE u.id = l.user_id)
          AND EXISTS (SELECT 1 FROM lk)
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
    res.status(500).json({ error: 'Failed to start payroll' });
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
    if (!batch) return res.status(404).json({ error: 'Payroll not found' });
    if (batch.status !== 'draft') {
      return res.status(409).json({ error: 'This payroll is already approved. Reopen it to make changes.' });
    }
    const { add, remove } = parsed.data;
    if (!add.length && !remove.length) return res.json({ added: 0, removed: 0 });
    // One statement, one draft lock: an approval sees either none or all of
    // this change ("This period only" adds and removes together).
    // pay_batch_id IS NULL keeps an entry out of two runs.
    const [result] = await executeRawSql<{ added: number; removed: number; locked: boolean }>(sql`
      WITH ${lockDraft(id)}, added AS (
        UPDATE work_logs l SET pay_batch_id = ${id}
        WHERE ${add.length ? sql`l.id IN (${idList(add)})` : sql`false`}
          AND l.pay_batch_id IS NULL AND l.pay_hold_note IS NULL
          AND (l.work_date AT TIME ZONE 'America/New_York')::date <= ${batch.periodEnd}::date
          AND EXISTS (SELECT 1 FROM users u WHERE u.id = l.user_id)
          AND EXISTS (SELECT 1 FROM lk WHERE lk.user_id IS NULL OR lk.user_id = l.user_id)
        RETURNING l.id
      ), removed AS (
        UPDATE work_logs l SET pay_batch_id = NULL
        WHERE ${remove.length ? sql`l.id IN (${idList(remove)})` : sql`false`}
          AND l.pay_batch_id = ${id}
          AND EXISTS (SELECT 1 FROM lk)
        RETURNING l.id
      )
      SELECT (SELECT count(*) FROM added)::int AS added,
             (SELECT count(*) FROM removed)::int AS removed,
             EXISTS (SELECT 1 FROM lk) AS locked
    `);
    if (!result?.locked) {
      return res.status(409).json({ error: 'This payroll is already approved. Reopen it to make changes.' });
    }
    const added = Number(result.added) || 0;
    const removed = Number(result.removed) || 0;
    res.json({ added, removed });
  } catch (error) {
    logger.error('Error changing pay run entries:', error);
    res.status(500).json({ error: 'Failed to update payroll' });
  }
});

router.delete('/runs/:id', async (req, res) => {
  if (!requirePrepare(req, res)) return;
  const id = parseId(req.params.id);
  if (!id) return res.status(400).json({ error: 'Invalid payroll id' });
  try {
    // A reopened run has approval and delivery history; discarding it would
    // delete that, so only never-approved drafts can be discarded.
    // Hours marked paid before the app (is_historical) can also be undone:
    // that record only says "these were already paid", so removing it just
    // puts the hours back to not paid.
    const deleted = await executeRawSql<{ id: number }>(sql`
      DELETE FROM work_log_pay_batches b
      WHERE b.id = ${id}
        AND ((b.status = 'draft'
              AND NOT EXISTS (SELECT 1 FROM work_log_pay_events e
                              WHERE e.batch_id = b.id AND e.action = 'approved'))
             OR b.is_historical)
      RETURNING b.id
    `);
    if (!deleted.length) {
      const batch = await getBatch(id);
      return res.status(409).json({
        error:
          batch?.status === 'draft'
            ? 'This was approved before, so its history is kept and it can\'t be thrown away. Change the hours and approve it again.'
            : 'Approved payroll can\'t be thrown away',
      });
    }
    logger.log(`[PAY RUNS] #${id} discarded (or paid-before-the-app record undone) by ${(req as any).user?.id}`);
    res.status(204).send();
  } catch (error) {
    logger.error('Error discarding pay run:', error);
    res.status(500).json({ error: 'Failed to start over' });
  }
});

const markPaidSchema = z.object({
  userId: z.string().min(1),
  entryIds: z.array(z.number().int().positive()).min(1).max(5000),
  paidOn: z.string().refine(isDayKey),
});

/**
 * Hours paid before payroll was tracked in the app: the chosen entries are
 * recorded as paid on `paidOn` and locked, in one step (no draft). Entries
 * already in payroll are skipped; a hold on a chosen entry is cleared, since
 * it was paid. Undo = DELETE /runs/:id on the record this creates.
 */
router.post('/mark-paid', async (req, res) => {
  if (!requirePrepare(req, res)) return;
  const parsed = markPaidSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Choose entries and the date they were paid' });
  const { userId, entryIds, paidOn } = parsed.data;
  if (paidOn > getTodayString()) {
    return res.status(400).json({ error: "The paid date can't be in the future" });
  }
  try {
    const who = await actor(req);
    const ids = idList(entryIds);
    const eligible = sql`l.id IN (${ids}) AND l.user_id = ${userId} AND l.pay_batch_id IS NULL`;
    const localDate = sql`(l.work_date AT TIME ZONE 'America/New_York')::date`;
    const note = `Paid ${paidOn}, before payroll was tracked in the app`;
    // One statement: the record (already paid), its entries, the person's
    // line and the history. The chosen entries are locked first (and
    // re-checked as still not in payroll once locked), so the record's date
    // range and the entries it takes are the same set.
    const [result] = await executeRawSql<{ batchId: number | null; entries: number }>(sql`
      WITH pick AS (
        SELECT l.id, ${localDate} AS day FROM work_logs l WHERE ${eligible} FOR UPDATE
      ), span AS (
        SELECT min(day) AS first_day, max(day) AS last_day FROM pick
      ), b AS (
        INSERT INTO work_log_pay_batches
          (user_id, period_start, period_end, payday, funds_expected_on, status, is_historical,
           note, created_by_id, created_by_name, approved_at, approved_by_id, approved_by_name)
        SELECT ${userId}, first_day, last_day, ${paidOn}::date, ${paidOn}::date, 'paid', true,
               ${note}, ${who.id}, ${who.name}, now(), ${who.id}, ${who.name}
        FROM span WHERE first_day IS NOT NULL
        RETURNING id
      ), moved AS (
        UPDATE work_logs l SET pay_batch_id = (SELECT id FROM b), pay_hold_note = NULL
        WHERE l.id IN (SELECT id FROM pick) AND EXISTS (SELECT 1 FROM b)
        RETURNING l.hours * 60 + l.minutes AS minutes
      ), line AS (
        INSERT INTO work_log_pay_lines
          (batch_id, user_id, person_name, period_minutes, backlog_minutes, entry_count,
           status, initiated_on, paid_on)
        SELECT (SELECT id FROM b), ${userId},
               (SELECT ${PERSON_NAME} FROM users u WHERE u.id = ${userId}),
               sum(minutes), 0, count(*), 'paid', ${paidOn}::date, ${paidOn}::date
        FROM moved HAVING count(*) > 0
        RETURNING id
      ), ev AS (
        INSERT INTO work_log_pay_events
          (batch_id, action, user_id, effective_on, note, actor_id, actor_name)
        SELECT (SELECT id FROM b), 'paid', ${userId}, ${paidOn}::date, ${note}, ${who.id}, ${who.name}
        WHERE EXISTS (SELECT 1 FROM line)
      )
      SELECT (SELECT id FROM b) AS "batchId", (SELECT count(*) FROM moved)::int AS entries
    `);
    const entries = Number(result?.entries) || 0;
    if (!entries) {
      // Nothing was eligible after all (e.g. just put into payroll): drop
      // the empty record if one was made.
      if (result?.batchId) {
        await executeRawSql(sql`DELETE FROM work_log_pay_batches WHERE id = ${result.batchId}`);
      }
      return res.status(409).json({
        error: 'None of those entries can be marked paid (they may already be in payroll). Reload and try again.',
      });
    }
    logger.log(`[PAY RUNS] #${result.batchId}: ${entries} entries of ${userId} marked paid ${paidOn} by ${who.id}`);
    res.status(201).json({ id: result.batchId, marked: entries, skipped: entryIds.length - entries });
  } catch (error) {
    logger.error('Error marking entries paid:', error);
    res.status(500).json({ error: 'Failed to mark those entries paid' });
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
      WITH lk AS (
        UPDATE work_log_pay_batches SET status = status
        WHERE id = (SELECT pay_batch_id FROM work_logs WHERE id = ${logId}) AND status = 'draft'
        RETURNING id
      )
      UPDATE work_logs l
      SET pay_hold_note = ${note},
          pay_batch_id = CASE WHEN ${note}::text IS NOT NULL THEN NULL ELSE l.pay_batch_id END
      WHERE l.id = ${logId}
        AND (l.pay_batch_id IS NULL OR l.pay_batch_id IN (SELECT id FROM lk))
      RETURNING l.id
    `);
    if (!rows.length) {
      return res.status(409).json({ error: 'That entry is in approved payroll and is locked' });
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
    // Step 1: take the run out of draft. From here no entry can be added,
    // removed or edited (they all check the run is a draft on its own row).
    // A draft has no payment lines of its own; any found here are left over
    // from an approval that raced a reopen, so they go before the snapshot.
    // This approval's token goes on the row: its snapshot and undo only act
    // while the row still carries it. Approving a stalled run (an approval
    // that never finished) takes it over and finishes it.
    const token = randomUUID();
    const [flipped] = await executeRawSql<Record<string, any>>(sql`
      WITH f AS (
        UPDATE work_log_pay_batches r
        SET status = CASE WHEN r.is_historical THEN 'paid' ELSE 'approved' END,
            approved_at = now(), approved_by_id = ${who.id}, approved_by_name = ${who.name},
            note = COALESCE(${parsed.data.note || null}, r.note),
            approval_token = ${token}
        WHERE r.id = ${id} AND (r.status = 'draft' OR ${STALLED_APPROVAL})
        RETURNING r.id, r.is_historical, r.payday
      ), stale AS (
        DELETE FROM work_log_pay_lines WHERE batch_id IN (SELECT id FROM f) RETURNING id
      )
      SELECT id, is_historical AS "isHistorical", to_char(payday, 'YYYY-MM-DD') AS payday,
             (SELECT count(*) FROM stale)::int AS stale
      FROM f
    `);
    if (!flipped) {
      const batch = await getBatch(id);
      if (!batch) return res.status(404).json({ error: 'Payroll not found' });
      const [ready] = await executeRawSql<{ ok: boolean }>(sql`SELECT ${snapshotReady(id)} AS ok`);
      return res.status(409).json({
        error: ready?.ok
          ? 'These hours were already approved'
          : 'These hours are being approved right now. Reload in a minute.',
      });
    }
    const isHistorical = flipped.isHistorical === true || flipped.isHistorical === 't';
    if (Number(flipped.stale)) {
      logger.warn(`[PAY RUNS] #${id} approval removed ${flipped.stale} stale payment lines`);
    }
    // Back to draft, only if the run is still this approval's (a reopen and
    // someone else's approval may have overtaken it).
    const undo = async () =>
      (
        await executeRawSql<{ id: number }>(sql`
          UPDATE work_log_pay_batches
          SET status = 'draft', approved_at = NULL, approved_by_id = NULL, approved_by_name = NULL,
              approval_token = NULL
          WHERE id = ${id} AND status IN ('approved', 'paid') AND approval_token = ${token}
            AND NOT EXISTS (SELECT 1 FROM work_log_pay_lines WHERE batch_id = ${id})
          RETURNING id
        `)
      ).length > 0;

    let lineCount = 0;
    try {
      // Approvers may approve their own hours (TSP's call); the event says so.
      let ownNote: string | null = null;
      if (!isHistorical && who.id) {
        const [own] = await executeRawSql<{ m: number }>(sql`
          SELECT COALESCE(sum(hours * 60 + minutes), 0)::int AS m
          FROM work_logs WHERE pay_batch_id = ${id} AND user_id = ${who.id}
        `);
        const m = Number(own?.m) || 0;
        if (m) ownNote = `Includes the approver's own hours (${(m / 60).toFixed(2)} h)`;
      }
      const note = isHistorical
        ? `Catch-up recorded as paid on ${flipped.payday}`
        : [ownNote, parsed.data.note || null].filter(Boolean).join(' · ') || null;
      // Step 2: snapshot each person's hours and record the approval, in one
      // statement. A catch-up run is recorded as paid on its payday. It locks
      // the run's row first and re-checks it's still approved by this
      // approval (same token), so a reopen either lands before (nothing is
      // snapshotted) or waits until the snapshot is committed, and an
      // overtaken approval snapshots nothing.
      const [result] = await executeRawSql<{ lines: number }>(sql`
        WITH lk AS (
          UPDATE work_log_pay_batches SET status = status
          WHERE id = ${id} AND status IN ('approved', 'paid') AND approval_token = ${token}
          RETURNING id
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
          FROM work_log_pay_batches b
          JOIN work_logs l ON l.pay_batch_id = b.id
          JOIN users u ON u.id = l.user_id
          WHERE b.id IN (SELECT id FROM lk)
          GROUP BY b.id, b.period_start, b.payday, b.is_historical, l.user_id,
                   u.first_name, u.last_name, u.display_name, u.email
          ON CONFLICT (batch_id, user_id) DO NOTHING
          RETURNING id
        ), ev AS (
          INSERT INTO work_log_pay_events
            (batch_id, action, user_id, effective_on, note, actor_id, actor_name)
          SELECT ${eventValues(id, 'approved', who, { note })}
          WHERE EXISTS (SELECT 1 FROM lines)
        )
        SELECT (SELECT count(*) FROM lines)::int AS lines
      `);
      lineCount = Number(result?.lines) || 0;
    } catch (error) {
      await undo().catch(() => undefined);
      throw error;
    }
    if (lineCount === 0) {
      const undone = await undo();
      return res.status(409).json({
        error: undone
          ? 'Select at least one entry before approving'
          : 'Someone else changed this payroll while it was being approved. Reload to see it.',
      });
    }
    logger.log(`[PAY RUNS] #${id} approved by ${who.id}: ${lineCount} people`);

    let sent: { success: boolean; error?: string } | null = null;
    if (!isHistorical && parsed.data.sendTo.length) {
      try {
        sent = await sendRun(id, parsed.data.sendTo, req);
      } catch (error) {
        logger.error('Error sending pay run after approval:', error);
        sent = { success: false, error: 'The email could not be sent' };
      }
    }
    res.json({ success: true, lines: lineCount, sent });
  } catch (error) {
    logger.error('Error approving pay run:', error);
    res.status(500).json({ error: 'Failed to approve' });
  }
});

router.post('/runs/:id/reopen', async (req, res) => {
  if (!requirePrepare(req, res)) return;
  const id = parseId(req.params.id);
  if (!id) return res.status(400).json({ error: 'Invalid payroll id' });
  try {
    const who = await actor(req);
    // payment_recorded_at and send_claimed_at are on the run's own row, so a
    // payment or send landing at the same moment can't slip past this check.
    // The current delivery is cleared (the report_sent events keep the
    // history): the revised run gets a fresh report.
    const [result] = await executeRawSql<{ reopened: number }>(sql`
      WITH b AS (
        UPDATE work_log_pay_batches r
        SET status = 'draft', approved_at = NULL, approved_by_id = NULL, approved_by_name = NULL,
            sent_at = NULL, sent_to = NULL, sent_by_id = NULL, approval_token = NULL
        WHERE r.id = ${id}
          AND (
            (r.status IN ('approved', 'sent') AND NOT r.is_historical
             AND r.payment_recorded_at IS NULL
             AND (r.send_claimed_at IS NULL OR r.send_claimed_at < now() - interval '10 minutes'))
            -- An approval that never finished (catch-up runs included)
            OR ${STALLED_APPROVAL}
          )
        RETURNING r.id
      ), gone AS (
        DELETE FROM work_log_pay_lines WHERE batch_id IN (SELECT id FROM b) RETURNING id
      ), ev AS (
        INSERT INTO work_log_pay_events
          (batch_id, action, user_id, effective_on, note, actor_id, actor_name)
        SELECT ${eventValues(sql`b.id`, 'reopened', who)} FROM b
      )
      SELECT (SELECT count(*) FROM b)::int AS reopened
    `);
    if (!result || Number(result.reopened) === 0) {
      return res.status(409).json({
        error:
          "Only approved hours with no payment recorded can be reopened (and not while the email is being sent, or while this person has other payroll in progress).",
      });
    }
    logger.log(`[PAY RUNS] #${id} reopened by ${who.id}`);
    res.json({ success: true });
  } catch (error: any) {
    if (isDuplicateDraft(error)) {
      return res
        .status(409)
        .json({ error: 'This person already has payroll in progress. Finish or discard it first.' });
    }
    logger.error('Error reopening pay run:', error);
    res.status(500).json({ error: 'Failed to reopen' });
  }
});

/**
 * Email the report, one email per recipient. Each attempt is recorded per
 * recipient (report_sent / report_failed), so a failure shows on the run and
 * can be retried; a retry only goes to recipients not yet delivered to.
 * `sent_to` lists who actually got it. A claim on the row (taken only if the
 * run is still approved and not a draft) stops two sends running at once;
 * sending again to someone already delivered to needs `resend`.
 */
/** How long one email may take before the send gives up on it. Well under
 * the claim's 10-minute lease, which is renewed before every email. */
const EMAIL_TIMEOUT_MS = 2 * 60 * 1000;

async function sendRun(id: number, to: string[], req: Request, resend = false) {
  // The claim is this send's own (token): only it renews or releases it, so a
  // send that outlived its lease can't clear a newer send's claim.
  const claimToken = randomUUID();
  const [claim] = await executeRawSql<{ id: number }>(sql`
    UPDATE work_log_pay_batches SET send_claimed_at = now(), send_claim_token = ${claimToken}
    WHERE id = ${id} AND status <> 'draft' AND NOT is_historical
      AND ${snapshotReady(id)}
      AND (send_claimed_at IS NULL OR send_claimed_at < now() - interval '10 minutes')
    RETURNING id
  `);
  if (!claim) {
    const batch = await getBatch(id);
    if (!batch || batch.status === 'draft') {
      return { success: false, status: 409, error: 'Approve the hours before emailing them' };
    }
    if (batch.isHistorical) {
      return { success: false, status: 409, error: 'Catch-up runs have no report to send' };
    }
    const [ready] = await executeRawSql<{ ok: boolean }>(sql`SELECT ${snapshotReady(id)} AS ok`);
    if (!ready?.ok) {
      return { success: false, status: 409, error: 'The approval is still being saved. Try again in a moment.' };
    }
    return { success: false, status: 409, error: 'This report is being sent right now' };
  }
  const who = await actor(req);
  try {
    // Read after the claim, so this sees any send that just finished.
    const batch = (await getBatch(id))!;
    const norm = (e: string) => e.trim().toLowerCase();
    const delivered = (batch.sentTo || '').split(',').map((e) => e.trim()).filter(Boolean);
    // Who already has this report: sent_to, plus every successful delivery
    // event since the latest approval (each is committed as it happens, so a
    // send that stopped partway still counts what it delivered).
    const deliveredEvents = await executeRawSql<{ recipient: string }>(sql`
      SELECT DISTINCT e.recipient FROM work_log_pay_events e
      WHERE e.batch_id = ${id} AND e.action = 'report_sent' AND e.recipient IS NOT NULL
        AND e.id > ${latestApprovalId(id)}
    `);
    const already = new Set([...delivered, ...deliveredEvents.map((r) => r.recipient)].map(norm));
    const wanted = [...new Map(to.map((e) => [norm(e), e.trim()])).values()];
    const targets = resend ? wanted : wanted.filter((e) => !already.has(norm(e)));
    if (targets.length === 0) {
      return {
        success: false,
        status: 409,
        error: `This report was already delivered to ${[...already].join(', ')}. Choose "Send again" to send another copy.`,
      };
    }

    const people = toPeople(await loadLogs(sql`l.pay_batch_id = ${id}`));
    const email = buildPayRunEmail({ run: batch, arrives: batch.fundsExpectedOn, people });
    const sender = buildUserSender(who.user);
    const attachment = {
      content: Buffer.from(email.csv, 'utf8').toString('base64'),
      filename: email.csvFilename,
      contentType: 'text/csv',
    };
    const ok: string[] = [];
    const failed: string[] = [];
    let senderCopied = false;
    let stopped: string | null = null;
    for (const address of targets) {
      // Renew the lease before each email; if another send took it over
      // (ours expired), stop rather than deliver alongside it.
      const [held] = await executeRawSql<{ id: number }>(sql`
        UPDATE work_log_pay_batches SET send_claimed_at = now()
        WHERE id = ${id} AND send_claim_token = ${claimToken}
        RETURNING id
      `);
      if (!held) {
        stopped = 'This send took too long and another send took over. Check the run before retrying.';
        break;
      }
      let error: string | null = null;
      let timedOut = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const sending = sendEmailWithResult({
          to: address,
          from: sender.from,
          replyTo: sender.replyTo,
          // The sender's own copy goes with the first delivery only
          cc: senderCopied ? undefined : sender.senderCopyBcc,
          subject: email.subject,
          html: email.html,
          text: email.text,
          attachments: [attachment],
          emailStream: 'operational',
          // Pay information: no monitoring copy to the admin inbox.
          adminCopy: false,
        });
        const result = await Promise.race([
          sending,
          new Promise<null>((resolve) => {
            timer = setTimeout(() => resolve(null), EMAIL_TIMEOUT_MS);
          }),
        ]);
        if (result === null) {
          timedOut = true;
          error =
            'no answer from the email service after 2 minutes. It may still arrive: check with them before retrying';
          sending.catch(() => undefined);
        } else if (!result.success) {
          error = result.error || 'unknown error';
        }
      } catch (e) {
        error = (e as Error)?.message || 'unexpected error';
      } finally {
        if (timer) clearTimeout(timer);
      }
      if (error) {
        failed.push(`${address}: ${error}`);
        logger.error(`[PAY RUNS] Email for #${id} to ${address} failed:`, error);
        await recordEvent(id, 'report_failed', who, {
          note: `To ${address}: ${error}`,
          recipient: address,
        });
        // Don't keep going while the email service isn't answering
        if (timedOut) {
          stopped = 'The email service stopped answering, so the rest were not attempted.';
          break;
        }
      } else {
        senderCopied = true;
        ok.push(address);
        await recordEvent(id, 'report_sent', who, { note: `To ${address}`, recipient: address });
      }
    }
    if (ok.length) {
      const sentTo = [...new Map([...delivered, ...ok].map((e) => [norm(e), e])).values()].join(', ');
      await db
        .update(workLogPayBatches)
        .set({
          sentAt: new Date(),
          sentTo,
          sentById: who.id,
          status: sql`CASE WHEN ${workLogPayBatches.status} = 'approved' THEN 'sent' ELSE ${workLogPayBatches.status} END`,
        })
        .where(eq(workLogPayBatches.id, id));
      logger.log(`[PAY RUNS] #${id} sent to ${ok.join(', ')} by ${who.id}`);
    }
    if (failed.length || stopped) {
      const parts = [
        ok.length ? `Delivered to ${ok.join(', ')}.` : '',
        failed.length ? `Not delivered to ${failed.join('; ')}.` : '',
        stopped ?? '',
      ].filter(Boolean);
      return { success: false, status: stopped && !failed.length ? 409 : 502, error: parts.join(' ') };
    }
    return { success: true, status: 200 };
  } finally {
    // Release only our own claim
    await executeRawSql(sql`
      UPDATE work_log_pay_batches SET send_claimed_at = NULL, send_claim_token = NULL
      WHERE id = ${id} AND send_claim_token = ${claimToken}
    `);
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
    res.status(500).json({ error: 'Failed to send the email' });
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
      AND ${snapshotReady(sql`b.id`)}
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
    const who = await actor(req);
    const eventNote =
      [status === 'issue' ? note : null, source ? `Source: ${source}` : null]
        .filter(Boolean)
        .join(' · ') || null;
    // Keep the actual dates already recorded: marking paid keeps the
    // initiation date (or uses the payment date when none was recorded);
    // flagging an issue keeps both. Only "reset" clears them.
    const set =
      status === 'initiated'
        ? sql`status = 'initiated', initiated_on = ${date ?? null}::date, paid_on = NULL, issue_note = NULL`
        : status === 'paid'
          ? sql`status = 'paid', paid_on = ${date ?? null}::date,
                initiated_on = COALESCE(initiated_on, ${date ?? null}::date), issue_note = NULL`
          : status === 'issue'
            ? sql`status = 'issue', issue_note = ${note ?? null}`
            : sql`status = 'pending', initiated_on = NULL, paid_on = NULL, issue_note = NULL`;
    const recordsPayment = status === 'initiated' || status === 'paid';
    // One statement: lock the run (must still be approved, so a reopen can't
    // delete the line underneath), update the line, record the event. The
    // run is marked as having a payment only if this line is on it (the line
    // update below then always succeeds, since every payment change takes
    // this row lock first).
    const rows = await executeRawSql<{ userId: string }>(sql`
      WITH b AS (
        UPDATE work_log_pay_batches r
        SET payment_recorded_at = CASE
              WHEN ${recordsPayment}::boolean AND EXISTS (
                SELECT 1 FROM work_log_pay_lines pl WHERE pl.id = ${lineId} AND pl.batch_id = r.id)
              THEN COALESCE(r.payment_recorded_at, now())
              ELSE r.payment_recorded_at END
        WHERE r.id = ${id} AND r.status <> 'draft' AND NOT r.is_historical
        RETURNING r.id
      ), l AS (
        UPDATE work_log_pay_lines SET ${set}
        WHERE id = ${lineId} AND batch_id IN (SELECT id FROM b)
        RETURNING user_id
      ), ev AS (
        INSERT INTO work_log_pay_events
          (batch_id, action, user_id, effective_on, note, actor_id, actor_name)
        SELECT ${eventValues(id, status === 'pending' ? 'reset' : status, who, {
          userId: sql`l.user_id`,
          effectiveOn: date ?? null,
          note: eventNote,
        })} FROM l
      )
      SELECT user_id AS "userId" FROM l
    `);
    if (!rows.length) {
      const batch = await getBatch(id);
      if (!batch || batch.status === 'draft' || batch.isHistorical) {
        return res.status(409).json({ error: 'Payments can only be recorded once the hours are approved' });
      }
      return res.status(404).json({ error: 'Not found' });
    }
    await syncBatchStatus(id);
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
    const who = await actor(req);
    const set =
      status === 'initiated'
        ? sql`status = 'initiated', initiated_on = ${date}::date`
        : sql`status = 'paid', paid_on = ${date}::date, initiated_on = COALESCE(initiated_on, ${date}::date)`;
    const from = status === 'initiated' ? sql`('pending')` : sql`('pending', 'initiated')`;
    // One statement: lock the run, move the lines, record an event for each.
    // The run is marked as having a payment only if some line will move
    // (e.g. not when everyone left is flagged with an issue).
    const rows = await executeRawSql<{ userId: string }>(sql`
      WITH b AS (
        UPDATE work_log_pay_batches r
        SET payment_recorded_at = CASE
              WHEN EXISTS (SELECT 1 FROM work_log_pay_lines pl
                           WHERE pl.batch_id = r.id AND pl.status IN ${from})
              THEN COALESCE(r.payment_recorded_at, now())
              ELSE r.payment_recorded_at END
        WHERE r.id = ${id} AND r.status <> 'draft' AND NOT r.is_historical
          AND ${snapshotReady(sql`r.id`)}
        RETURNING r.id
      ), l AS (
        UPDATE work_log_pay_lines SET ${set}
        WHERE batch_id IN (SELECT id FROM b) AND status IN ${from}
        RETURNING user_id
      ), ev AS (
        INSERT INTO work_log_pay_events
          (batch_id, action, user_id, effective_on, note, actor_id, actor_name)
        SELECT ${eventValues(id, status, who, {
          userId: sql`l.user_id`,
          effectiveOn: date,
          note: source ? `Source: ${source}` : null,
        })} FROM l
      )
      SELECT user_id AS "userId" FROM l
    `);
    if (!rows.length) {
      const batch = await getBatch(id);
      if (!batch || batch.status === 'draft' || batch.isHistorical) {
        return res.status(409).json({ error: 'Payments can only be recorded once the hours are approved' });
      }
      const [ready] = await executeRawSql<{ ok: boolean }>(sql`SELECT ${snapshotReady(id)} AS ok`);
      if (!ready?.ok) {
        return res
          .status(409)
          .json({ error: 'The approval is still being saved. Try again in a moment.' });
      }
    }
    await syncBatchStatus(id);
    logger.log(`[PAY RUNS] #${id} ${rows.length} lines -> ${status} by ${who.id}`);
    res.json({ updated: rows.length });
  } catch (error) {
    logger.error('Error recording payments:', error);
    res.status(500).json({ error: 'Failed to save' });
  }
});

export default router;
