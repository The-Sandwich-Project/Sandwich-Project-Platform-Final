/**
 * Timesheets: biweekly pay runs built from work logs (payroll).
 *
 *   GET    /draft?periodEnd=YYYY-MM-DD  everyone's unpaid hours up to the period end
 *   POST   /                            approve: create a timesheet, mark its logs paid
 *   GET    /                            approved timesheets, newest first
 *   GET    /:id                         one timesheet with everyone's entries
 *   POST   /:id/share                   email it (summary + CSV) to someone, e.g. Noel
 *   DELETE /:id                         reopen: its logs go back to unpaid
 *
 * Everything here needs WORK_LOGS_TIMESHEETS. Period math and grouping live in
 * shared/work-log-timesheets.ts; see docs/data-model.md (Timesheets).
 */
import { Router } from 'express';
import { z } from 'zod';
import { desc, eq, sql, type SQL } from 'drizzle-orm';
import { workLogTimesheets } from '@shared/schema';
import { PERMISSIONS } from '@shared/auth-utils';
import { getTodayString } from '@shared/date-utils';
import {
  addDaysToKey,
  defaultTimesheetPeriod,
  groupLogsByPerson,
  isDayKey,
  periodEndingOn,
  TIMESHEET_PERIOD_DAYS,
  type TimesheetLog,
  type TimesheetPersonRow,
} from '@shared/work-log-timesheets';
import { db, executeRawSql } from '../db';
import { requirePermission } from '../middleware/auth';
import { storage } from '../storage';
import { sendEmailWithResult } from '../services/email';
import { buildUserSender } from '../utils/user-sender';
import { buildTimesheetEmail } from '../services/work-log-timesheet-email';
import { logger } from '../utils/production-safe-logger';

const router = Router();
router.use(requirePermission(PERMISSIONS.WORK_LOGS_TIMESHEETS));

const dayKey = z.string().refine(isDayKey, { message: 'Expected a date (YYYY-MM-DD)' });

const approveSchema = z.object({
  periodEnd: dayKey,
  paidOn: dayKey,
  note: z.string().max(2000).optional(),
  logIds: z.array(z.number().int().positive()).min(1).max(5000),
});

const shareSchema = z.object({
  to: z.string().trim().email(),
});

type LogRow = {
  id: number;
  userId: string;
  description: string;
  minutes: number;
  workDate: string;
  timesheetId: number | null;
  paidOn: string | null;
  name: string;
  email: string | null;
};

/** Logs matching `where` (aliases: l = work_logs), with each person's name. */
async function loadLogs(where: SQL) {
  const rows = await executeRawSql<LogRow>(sql`
    SELECT l.id,
           l.user_id AS "userId",
           l.description,
           (l.hours * 60 + l.minutes)::int AS minutes,
           to_char((l.work_date AT TIME ZONE 'America/New_York')::date, 'YYYY-MM-DD') AS "workDate",
           l.timesheet_id AS "timesheetId",
           to_char(t.paid_on, 'YYYY-MM-DD') AS "paidOn",
           COALESCE(
             NULLIF(BTRIM(CONCAT_WS(' ', u.first_name, u.last_name)), ''),
             NULLIF(BTRIM(u.display_name), ''),
             u.email,
             l.user_id
           ) AS name,
           COALESCE(NULLIF(BTRIM(u.preferred_email), ''), u.email) AS email
    FROM work_logs l
    LEFT JOIN users u ON u.id = l.user_id
    LEFT JOIN work_log_timesheets t ON t.id = l.timesheet_id
    WHERE ${where}
  `);
  const people = new Map<string, TimesheetPersonRow>();
  const logs: TimesheetLog[] = rows.map((r) => {
    people.set(r.userId, { userId: r.userId, name: r.name, email: r.email });
    return {
      id: Number(r.id),
      userId: r.userId,
      description: r.description,
      minutes: Number(r.minutes),
      workDate: r.workDate,
      timesheetId: r.timesheetId == null ? null : Number(r.timesheetId),
      paidOn: r.paidOn,
    };
  });
  return groupLogsByPerson(logs, people);
}

function parseId(raw: string): number | null {
  const id = Number(raw);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

async function currentUserName(userId: string | undefined) {
  if (!userId) return { user: null, name: null };
  const user = await storage.getUser(userId);
  const name =
    [user?.firstName, user?.lastName].filter(Boolean).join(' ').trim() ||
    user?.displayName ||
    user?.email ||
    null;
  return { user, name };
}

// Everyone's unpaid hours up to the end of a pay period (older unpaid hours
// included: they're backlog). Defaults to the period after the last timesheet.
router.get('/draft', async (req, res) => {
  try {
    const requested = req.query.periodEnd;
    if (requested !== undefined && !isDayKey(requested)) {
      return res.status(400).json({ error: 'periodEnd must be a date (YYYY-MM-DD)' });
    }
    const [last] = await db
      .select({
        periodEnd: workLogTimesheets.periodEnd,
        sharedTo: workLogTimesheets.sharedTo,
      })
      .from(workLogTimesheets)
      .orderBy(desc(workLogTimesheets.periodEnd), desc(workLogTimesheets.id))
      .limit(1);
    const [lastShared] = await db
      .select({ sharedTo: workLogTimesheets.sharedTo })
      .from(workLogTimesheets)
      .where(sql`${workLogTimesheets.sharedTo} IS NOT NULL`)
      .orderBy(desc(workLogTimesheets.sharedAt))
      .limit(1);

    const period =
      typeof requested === 'string'
        ? periodEndingOn(requested)
        : defaultTimesheetPeriod(getTodayString(), last?.periodEnd ?? null);

    const people = await loadLogs(sql`
      l.timesheet_id IS NULL
      AND (l.work_date AT TIME ZONE 'America/New_York')::date <= ${period.end}::date
    `);

    res.json({
      period,
      periodDays: TIMESHEET_PERIOD_DAYS,
      lastPeriodEnd: last?.periodEnd ?? null,
      lastSharedTo: lastShared?.sharedTo ?? null,
      people,
    });
  } catch (error) {
    logger.error('Error building timesheet draft:', error);
    res.status(500).json({ error: 'Failed to load unpaid hours' });
  }
});

// Approve: create the timesheet and mark the chosen logs paid, in one
// statement (the Neon HTTP driver has no transactions). Logs that were paid
// meanwhile, or that fall after the period end, are skipped.
router.post('/', async (req, res) => {
  const parsed = approveSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid timesheet' });
  }
  const { periodEnd, paidOn, note, logIds } = parsed.data;
  const periodStart = addDaysToKey(periodEnd, -(TIMESHEET_PERIOD_DAYS - 1));
  const ids = [...new Set(logIds)];

  try {
    const { name } = await currentUserName(req.user?.id);
    const [result] = await executeRawSql<{ id: number; paid: number; minutes: number }>(sql`
      WITH ts AS (
        INSERT INTO work_log_timesheets
          (period_start, period_end, paid_on, note, approved_by_id, approved_by_name)
        VALUES (
          ${periodStart}::date, ${periodEnd}::date, ${paidOn}::date,
          ${note?.trim() || null}, ${req.user?.id ?? null}, ${name}
        )
        RETURNING id
      ), paid AS (
        UPDATE work_logs SET timesheet_id = (SELECT id FROM ts)
        WHERE id IN (${sql.join(ids.map((id) => sql`${id}`), sql`, `)})
          AND timesheet_id IS NULL
          AND (work_date AT TIME ZONE 'America/New_York')::date <= ${periodEnd}::date
        RETURNING hours * 60 + minutes AS minutes
      )
      SELECT (SELECT id FROM ts) AS id,
             (SELECT count(*) FROM paid)::int AS paid,
             (SELECT COALESCE(sum(minutes), 0) FROM paid)::int AS minutes
    `);

    const id = Number(result.id);
    const paid = Number(result.paid);
    if (paid === 0) {
      await db.delete(workLogTimesheets).where(eq(workLogTimesheets.id, id));
      return res.status(409).json({
        error: 'None of those entries are still unpaid. Refresh and try again.',
      });
    }
    logger.log(
      `[TIMESHEETS] #${id} approved by ${req.user?.id}: ${paid} entries, ${result.minutes} minutes, period ${periodStart}..${periodEnd}`
    );
    res.status(201).json({
      id,
      paid,
      skipped: ids.length - paid,
      minutes: Number(result.minutes),
    });
  } catch (error) {
    logger.error('Error approving timesheet:', error);
    res.status(500).json({ error: 'Failed to approve timesheet' });
  }
});

router.get('/', async (_req, res) => {
  try {
    const rows = await executeRawSql<Record<string, unknown>>(sql`
      SELECT t.id,
             to_char(t.period_start, 'YYYY-MM-DD') AS "periodStart",
             to_char(t.period_end, 'YYYY-MM-DD') AS "periodEnd",
             to_char(t.paid_on, 'YYYY-MM-DD') AS "paidOn",
             t.note,
             t.approved_at AS "approvedAt",
             t.approved_by_name AS "approvedByName",
             t.shared_at AS "sharedAt",
             t.shared_to AS "sharedTo",
             count(l.id)::int AS "entryCount",
             count(DISTINCT l.user_id)::int AS "peopleCount",
             COALESCE(sum(l.hours * 60 + l.minutes), 0)::int AS minutes
      FROM work_log_timesheets t
      LEFT JOIN work_logs l ON l.timesheet_id = t.id
      GROUP BY t.id
      ORDER BY t.period_end DESC, t.id DESC
      LIMIT 200
    `);
    res.json({ timesheets: rows });
  } catch (error) {
    logger.error('Error listing timesheets:', error);
    res.status(500).json({ error: 'Failed to load timesheets' });
  }
});

async function loadTimesheet(id: number) {
  const [timesheet] = await db
    .select()
    .from(workLogTimesheets)
    .where(eq(workLogTimesheets.id, id));
  if (!timesheet) return null;
  const people = await loadLogs(sql`l.timesheet_id = ${id}`);
  return { timesheet, people };
}

router.get('/:id', async (req, res) => {
  const id = parseId(req.params.id);
  if (!id) return res.status(400).json({ error: 'Invalid timesheet id' });
  try {
    const found = await loadTimesheet(id);
    if (!found) return res.status(404).json({ error: 'Timesheet not found' });
    res.json(found);
  } catch (error) {
    logger.error('Error loading timesheet:', error);
    res.status(500).json({ error: 'Failed to load timesheet' });
  }
});

router.post('/:id/share', async (req, res) => {
  const id = parseId(req.params.id);
  if (!id) return res.status(400).json({ error: 'Invalid timesheet id' });
  const parsed = shareSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Enter a valid email address' });
  }
  try {
    const found = await loadTimesheet(id);
    if (!found) return res.status(404).json({ error: 'Timesheet not found' });
    const { timesheet, people } = found;

    const email = buildTimesheetEmail({
      periodStart: timesheet.periodStart,
      periodEnd: timesheet.periodEnd,
      paidOn: timesheet.paidOn,
      note: timesheet.note,
      approvedByName: timesheet.approvedByName,
      people,
    });
    const { user } = await currentUserName(req.user?.id);
    const sender = buildUserSender(user);

    const result = await sendEmailWithResult({
      to: parsed.data.to,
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
      logger.error(`[TIMESHEETS] Email for #${id} failed:`, result.error);
      return res.status(502).json({ error: 'The email could not be sent. Try again in a minute.' });
    }

    await db
      .update(workLogTimesheets)
      .set({
        sharedAt: new Date(),
        sharedTo: parsed.data.to,
        sharedById: req.user?.id ?? null,
      })
      .where(eq(workLogTimesheets.id, id));
    res.json({ success: true });
  } catch (error) {
    logger.error('Error sharing timesheet:', error);
    res.status(500).json({ error: 'Failed to send timesheet' });
  }
});

// Reopen: deleting the timesheet puts its logs back to unpaid (and unlocks
// them) through the ON DELETE SET NULL on work_logs.timesheet_id.
router.delete('/:id', async (req, res) => {
  const id = parseId(req.params.id);
  if (!id) return res.status(400).json({ error: 'Invalid timesheet id' });
  try {
    const deleted = await db
      .delete(workLogTimesheets)
      .where(eq(workLogTimesheets.id, id))
      .returning({ id: workLogTimesheets.id });
    if (deleted.length === 0) return res.status(404).json({ error: 'Timesheet not found' });
    logger.log(`[TIMESHEETS] #${id} reopened by ${req.user?.id}`);
    res.status(204).send();
  } catch (error) {
    logger.error('Error reopening timesheet:', error);
    res.status(500).json({ error: 'Failed to reopen timesheet' });
  }
});

export default router;
