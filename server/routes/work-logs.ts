import { Router } from 'express';
import { z } from 'zod';
import { eq, desc, sql, and, or, lt, getTableColumns } from 'drizzle-orm';
import {
  workLogs,
  workLogTimers,
  workLogPayBatches,
  workLogPayLines,
} from '@shared/schema';
import {
  DEFAULT_PAY_SCHEDULE,
  duePeriodEnd,
  periodContaining,
} from '@shared/work-log-pay';
import { getTodayString } from '@shared/date-utils';
import { db, executeRawSql } from '../db';
import { canEditWorkLog, isWorkLogLocked, PERMISSIONS } from '@shared/auth-utils';
import {
  requirePermission,
  requireOwnershipPermission,
} from '../middleware/auth';
import { storage } from '../storage';
import { logger } from '../utils/production-safe-logger';

// Default and maximum limits for pagination to prevent unbounded queries
// Default is set high (1000) to maintain backwards compatibility since client doesn't paginate yet
const DEFAULT_LIMIT = 1000;
const MAX_LIMIT = 5000;

const router = Router();

const LOCKED_MESSAGE =
  "These hours are approved for payroll and locked. Ask whoever runs payroll to reopen it if they need changing.";

/**
 * CTE `lk`: locks the draft pay run this entry is in (if it's in one and the
 * run is still a draft). Edits join on it, so an approval can't snapshot the
 * run while an entry in it is changing: approval takes the run out of draft
 * on the same row first. See server/routes/work-log-pay.ts.
 */
function lockEntryDraft(logId: number) {
  return sql`lk AS (
    UPDATE work_log_pay_batches SET status = status
    WHERE id = (SELECT pay_batch_id FROM work_logs WHERE id = ${logId}) AND status = 'draft'
    RETURNING id, period_end
  )`;
}

// Zod schema for validation
const insertWorkLogSchema = z.object({
  description: z.string().min(1),
  // Payroll staff logging hours for someone who doesn't use the app (create only)
  userId: z.string().min(1).optional(),
  hours: z.number().int().min(0).max(24),
  minutes: z.number().int().min(0).max(59),
  workDate: z.string().refine((date) => !isNaN(Date.parse(date)), {
    message: 'Invalid date format',
  }),
}).refine((data) => data.hours < 24 || data.minutes === 0, {
  message: 'Minutes must be 0 when hours is 24',
});

const startTimerSchema = z.object({
  description: z.string().max(2000).optional(),
});

const stopTimerSchema = z.object({
  timerId: z.number().int().positive().optional(),
  description: z.string().max(2000).optional(),
});

// Middleware to check if user is super admin or admin
function isSuperAdmin(req: any) {
  return req.user?.role === 'super_admin' || req.user?.role === 'admin';
}

/** Payroll staff: may log hours for others. Not every admin: payroll access is
 * WORK_LOGS_TIMESHEETS (or super_admin), matching the pay-run routes. */
function canRunPayroll(req: any) {
  const permissions = Array.isArray(req.user?.permissions) ? req.user.permissions : [];
  return req.user?.role === 'super_admin' || permissions.includes(PERMISSIONS.WORK_LOGS_TIMESHEETS);
}

// Get work logs - Check permissions first
router.get('/', async (req, res) => {
  try {
    // Check authentication
    if (!req.user) {
      return res.status(401).json({ error: 'Authentication required' });
    }

    const userId = req.user?.id;
    const userEmail = req.user?.email;
    const userRole = req.user?.role;

    // Parse pagination params with safe defaults
    const requestedLimit = parseInt(req.query.limit as string) || DEFAULT_LIMIT;
    const limit = Math.min(Math.max(1, requestedLimit), MAX_LIMIT);
    const offset = Math.max(0, parseInt(req.query.offset as string) || 0);

    logger.log(
      `[WORK LOGS] User: ${userId}, Email: ${userEmail}, Role: ${userRole}`
    );

    // Check if user has any work log permissions
    const permissions = Array.isArray(req.user?.permissions)
      ? req.user.permissions
      : [];
    const canCreate = permissions.includes(PERMISSIONS.WORK_LOGS_ADD);
    const canViewOwn =
      canCreate ||
      permissions.includes(PERMISSIONS.WORK_LOGS_VIEW) ||
      permissions.includes(PERMISSIONS.WORK_LOGS_EDIT_OWN) ||
      permissions.includes(PERMISSIONS.WORK_LOGS_DELETE_OWN);
    // Running payroll means seeing everyone's hours.
    const canViewAll =
      permissions.includes(PERMISSIONS.WORK_LOGS_VIEW_ALL) ||
      permissions.includes(PERMISSIONS.WORK_LOGS_TIMESHEETS);
    const isAdmin = isSuperAdmin(req) || userEmail === 'mdlouza@gmail.com';

    logger.log(
      `[WORK LOGS] Permissions - canCreate: ${canCreate}, canViewOwn: ${canViewOwn}, canViewAll: ${canViewAll}, isAdmin: ${isAdmin}`
    );

    if (!canViewOwn && !canViewAll && !isAdmin) {
      return res
        .status(403)
        .json({ error: 'Insufficient permissions to view work logs' });
    }

    if (!canViewAll && !isAdmin && !userId) {
      return res.status(400).json({ error: 'User context missing' });
    }
    // ?userId= narrows to one person (Christine reviewing someone's hours).
    // Anyone may pass their own id; only view-all users may pass another's.
    const personFilter = req.query.userId;
    if (personFilter !== undefined) {
      if (typeof personFilter !== 'string' || !personFilter) {
        return res.status(400).json({ error: 'Invalid userId' });
      }
      if (!canViewAll && !isAdmin && personFilter !== userId) {
        return res
          .status(403)
          .json({ error: "Insufficient permissions to view this person's work logs" });
      }
    }
    const scope =
      typeof personFilter === 'string'
        ? eq(workLogs.userId, personFilter)
        : canViewAll || isAdmin
          ? sql`true`
          : eq(workLogs.userId, userId!);
    if (req.query.summary === 'true') {
      const beforeWeek = req.query.beforeWeek;
      if (beforeWeek !== undefined && (typeof beforeWeek !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(beforeWeek) || !Number.isFinite(Date.parse(beforeWeek)))) {
        return res.status(400).json({ error: 'Invalid week cursor' });
      }
      // Aggregate the full authorized history, but return at most 50 week headings.
      // Work-log history uses Sunday–Saturday weeks.
      const today = getTodayString();
      const dueThrough = duePeriodEnd(today);
      const [report] = await executeRawSql<{
        totals: { week: number; month: number; all: number; outstanding: number };
        anyInPayRuns: boolean;
        currentWeek: string;
        groups: { key: string; minutes: number; count: number }[];
      }>(sql`
        WITH dates AS (
          SELECT (CURRENT_TIMESTAMP AT TIME ZONE 'America/New_York')::date AS today
        ), periods AS (
          SELECT today, today - EXTRACT(DOW FROM today)::int AS week FROM dates
        ), entries AS (
          SELECT (${workLogs.workDate} AT TIME ZONE 'America/New_York')::date AS day,
                 ${workLogs.hours} * 60 + ${workLogs.minutes} AS minutes,
                 ${workLogs.payBatchId} AS pay_batch_id,
                 ${workLogs.excludedFromPayroll} AS excluded_from_payroll
          FROM ${workLogs} WHERE ${scope}
        ), weeks AS (
          SELECT day - EXTRACT(DOW FROM day)::int AS week,
                 SUM(minutes) AS minutes, COUNT(*) AS count FROM entries GROUP BY 1
        ), page AS (
          SELECT * FROM weeks
          WHERE ${beforeWeek === undefined ? sql`true` : sql`week < ${beforeWeek}::date`}
          ORDER BY week DESC LIMIT 51
        )
        SELECT json_build_object(
          'week', COALESCE(SUM(minutes) FILTER (WHERE day >= periods.week AND day < periods.week + 7), 0),
          'month', COALESCE(SUM(minutes) FILTER (WHERE date_trunc('month', day) = date_trunc('month', periods.today)), 0),
          'all', COALESCE(SUM(minutes), 0),
          'outstanding', COALESCE(SUM(minutes) FILTER (WHERE entries.day <= ${dueThrough}::date AND pay_batch_id IS NULL AND NOT excluded_from_payroll), 0)
        ) AS totals,
        COALESCE(bool_or(pay_batch_id IS NOT NULL), false) AS "anyInPayRuns",
        to_char(periods.week, 'YYYY-MM-DD') AS "currentWeek",
        COALESCE((SELECT json_agg(json_build_object('key', to_char(week, 'YYYY-MM-DD'), 'minutes', minutes, 'count', count) ORDER BY week DESC) FROM page), '[]'::json) AS groups
        FROM periods LEFT JOIN entries ON true GROUP BY periods.week, periods.today
      `);
      const groups = report.groups.slice(0, 50);
      // So outstanding entries from earlier pay periods can be marked as such
      const currentPayPeriod = periodContaining(today, DEFAULT_PAY_SCHEDULE);
      return res.json({
        ...report,
        groups,
        currentPayPeriod,
        dueThrough,
        // So each earlier entry can name the pay period it belongs to
        paySchedule: DEFAULT_PAY_SCHEDULE,
        nextWeek: report.groups.length > 50 ? groups[groups.length - 1].key : null,
      });
    }

    if (req.query.week !== undefined) {
      const week = req.query.week;
      const beforeDate = req.query.beforeDate;
      const beforeId = Number(req.query.beforeId);
      if (typeof week !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(week) || !Number.isFinite(Date.parse(week)) || new Date(week).getUTCDay() !== 0 ||
          (beforeDate !== undefined && (typeof beforeDate !== 'string' || !Number.isFinite(Date.parse(beforeDate)) || !Number.isSafeInteger(beforeId) || beforeId < 1))) {
        return res.status(400).json({ error: 'Invalid week or entry cursor' });
      }
      const localDate = sql`(${workLogs.workDate} AT TIME ZONE 'America/New_York')::date`;
      const logs = await db
        .select({
          ...getTableColumns(workLogs),
          cursorDate: sql<string>`to_char(${workLogs.workDate} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
          // Pay status: the run's status and payday, and this person's line in it
          payBatchStatus: workLogPayBatches.status,
          payday: sql<string | null>`to_char(${workLogPayBatches.payday}, 'YYYY-MM-DD')`,
          payLineStatus: workLogPayLines.status,
          paidOn: sql<string | null>`to_char(${workLogPayLines.paidOn}, 'YYYY-MM-DD')`,
          initiatedOn: sql<string | null>`to_char(${workLogPayLines.initiatedOn}, 'YYYY-MM-DD')`,
        })
        .from(workLogs)
        .leftJoin(workLogPayBatches, eq(workLogPayBatches.id, workLogs.payBatchId))
        .leftJoin(
          workLogPayLines,
          and(
            eq(workLogPayLines.batchId, workLogs.payBatchId),
            eq(workLogPayLines.userId, workLogs.userId)
          )
        )
        .where(and(scope, sql`${localDate} >= ${week}::date AND ${localDate} < ${week}::date + 7`,
          beforeDate !== undefined ? or(sql`${workLogs.workDate} < ${beforeDate}::timestamptz`, and(sql`${workLogs.workDate} = ${beforeDate}::timestamptz`, lt(workLogs.id, beforeId))) : undefined))
        .orderBy(desc(workLogs.workDate), desc(workLogs.id))
        .limit(101);
      const data = logs.slice(0, 100);
      const last = data[data.length - 1];
      return res.json({
        data: data.map(({ cursorDate, ...log }) => log),
        nextCursor: logs.length > 100 ? { date: last.cursorDate, id: last.id } : null,
      });
    }

    // Only users with explicit WORK_LOGS_VIEW_ALL permission can see ALL work logs
    if (canViewAll || isAdmin) {
      logger.log(`[WORK LOGS] ViewAll permission - fetching logs with limit ${limit}, offset ${offset}`);
      
      // Get total count for pagination
      const [totalResult] = await db.select({ count: sql<number>`count(*)` }).from(workLogs);
      const total = Number(totalResult?.count || 0);
      
      const logs = await db
        .select()
        .from(workLogs)
        .orderBy(desc(workLogs.workDate), desc(workLogs.id))
        .limit(limit)
        .offset(offset);
      logger.log(
        `[WORK LOGS] Found ${logs.length} logs (page)`
      );
      return res.json({
        data: logs,
        total,
        limit,
        offset,
        hasMore: offset + logs.length < total
      });
    }

    if (!userId) {
      return res.status(400).json({ error: 'User context missing' });
    }

    logger.log(
      `[WORK LOGS] Regular user access - fetching logs for ${userId} with limit ${limit}, offset ${offset}`
    );
    
    // Get total count for pagination
    const [totalResult] = await db
      .select({ count: sql<number>`count(*)` })
      .from(workLogs)
      .where(eq(workLogs.userId, userId));
    const total = Number(totalResult?.count || 0);
    
    const logs = await db
      .select()
      .from(workLogs)
      .where(eq(workLogs.userId, userId))
      .orderBy(desc(workLogs.workDate), desc(workLogs.id))
      .limit(limit)
      .offset(offset);
    logger.log(
      `[WORK LOGS] Found ${logs.length} logs for user ${userId} (page)`
    );
    return res.json({
      data: logs,
      total,
      limit,
      offset,
      hasMore: offset + logs.length < total
    });
  } catch (error) {
    logger.error('Error fetching work logs:', error);
    res.status(500).json({ error: 'Failed to fetch work logs' });
  }
});

// People who have logged hours, for the "Viewing: <person>" picker.
// Only for those who can see everyone's logs.
router.get('/people', async (req, res) => {
  const permissions = Array.isArray(req.user?.permissions) ? req.user.permissions : [];
  const allowed =
    isSuperAdmin(req) ||
    req.user?.email === 'mdlouza@gmail.com' ||
    permissions.includes(PERMISSIONS.WORK_LOGS_VIEW_ALL) ||
    permissions.includes(PERMISSIONS.WORK_LOGS_TIMESHEETS);
  if (!allowed) {
    return res.status(403).json({ error: 'Insufficient permissions to list people' });
  }
  try {
    // ?all=true: every active user, for payroll staff logging hours for
    // someone who hasn't logged any yet
    if (req.query.all === 'true') {
      if (!canRunPayroll(req)) {
        return res.status(403).json({ error: 'Insufficient permissions to list people' });
      }
      const people = await executeRawSql<{ userId: string; name: string }>(sql`
        SELECT u.id AS "userId",
               COALESCE(NULLIF(BTRIM(CONCAT_WS(' ', u.first_name, u.last_name)), ''),
                        NULLIF(BTRIM(u.display_name), ''), u.email, u.id) AS name
        FROM users u WHERE u.is_active IS NOT FALSE
        ORDER BY 2
      `);
      return res.json({ people });
    }
    const people = await executeRawSql<{ userId: string; name: string }>(sql`
      SELECT l.user_id AS "userId",
             COALESCE(
               NULLIF(BTRIM(CONCAT_WS(' ', u.first_name, u.last_name)), ''),
               NULLIF(BTRIM(u.display_name), ''),
               u.email,
               l.user_id
             ) AS name
      -- Plus anyone with payroll (pay runs), so a draft stays reachable even
      -- if all of that person's entries were deleted
      FROM (SELECT user_id FROM work_logs
            UNION SELECT user_id FROM work_log_pay_batches WHERE user_id IS NOT NULL) l
      LEFT JOIN users u ON u.id = l.user_id
      ORDER BY 2
    `);
    res.json({ people });
  } catch (error) {
    logger.error('Error listing work log people:', error);
    res.status(500).json({ error: 'Failed to list people' });
  }
});

// Create a new work log
router.post(
  '/',
  // Payroll staff can log hours (for others) without WORK_LOGS_ADD
  (req, res, next) =>
    canRunPayroll(req) ? next() : requirePermission(PERMISSIONS.WORK_LOGS_ADD)(req, res, next),
  async (req, res) => {
    const result = insertWorkLogSchema.safeParse(req.body);
    if (!result.success)
      return res.status(400).json({ error: result.error.message });
    
    if (!req.user?.id) {
      return res.status(400).json({ error: 'User context missing' });
    }

    const forUserId = result.data.userId ?? req.user.id;
    const forSomeoneElse = forUserId !== req.user.id;
    if (forSomeoneElse) {
      if (!canRunPayroll(req)) {
        return res
          .status(403)
          .json({ error: 'Only payroll staff can log hours for someone else' });
      }
      const target = await storage.getUser(forUserId);
      if (!target) return res.status(400).json({ error: 'That person was not found' });
    }

    try {
      const log = await db
        .insert(workLogs)
        .values({
          userId: forUserId,
          enteredById: forSomeoneElse ? req.user.id : null,
          description: result.data.description,
          hours: result.data.hours,
          minutes: result.data.minutes,
          workDate: new Date(result.data.workDate),
        })
        .returning();
      res.status(201).json(log[0]);
    } catch (error) {
      logger.error('Error creating work log:', error);
      res.status(500).json({ error: 'Failed to create work log' });
    }
  }
);

// --- Start/stop stopwatch ---------------------------------------------------
// Declared before the '/:id' handlers so '/timer' isn't swallowed by the param route.

// Get the caller's running timer (null when nothing is running)
router.get(
  '/timer',
  requirePermission(PERMISSIONS.WORK_LOGS_ADD),
  async (req, res) => {
    if (!req.user?.id) {
      return res.status(401).json({ error: 'Authentication required' });
    }
    try {
      const [timer] = await db
        .select()
        .from(workLogTimers)
        .where(eq(workLogTimers.userId, req.user.id));
      res.set('Cache-Control', 'no-store').json({ timer: timer || null });
    } catch (error) {
      logger.error('Error fetching work log timer:', error);
      res.status(500).json({ error: 'Failed to fetch work log timer' });
    }
  }
);

// Start the clock
router.post(
  '/timer/start',
  requirePermission(PERMISSIONS.WORK_LOGS_ADD),
  async (req, res) => {
    if (!req.user?.id) {
      return res.status(400).json({ error: 'User context missing' });
    }
    const result = startTimerSchema.safeParse(req.body ?? {});
    if (!result.success)
      return res.status(400).json({ error: result.error.message });

    try {
      // Let the unique index on user_id decide the winner, so two tabs clicking
      // "Start Work" at once can't create two timers.
      const [timer] = await db
        .insert(workLogTimers)
        .values({
          userId: req.user.id,
          startedAt: new Date(),
          description: result.data.description?.trim() || null,
        })
        .onConflictDoNothing({ target: workLogTimers.userId })
        .returning();

      if (!timer) {
        const [existing] = await db
          .select()
          .from(workLogTimers)
          .where(eq(workLogTimers.userId, req.user.id));
        return res
          .status(409)
          .json({ error: 'A timer already exists', timer: existing || null });
      }

      res.status(201).json({ timer });
    } catch (error) {
      logger.error('Error starting work log timer:', error);
      res.status(500).json({ error: 'Failed to start work log timer' });
    }
  }
);

const changeTimerSchema = z.object({ timerId: z.number().int().positive() });

router.post(
  '/timer/:action(pause|resume)',
  requirePermission(PERMISSIONS.WORK_LOGS_ADD),
  async (req, res) => {
    if (!req.user?.id) return res.status(401).json({ error: 'Authentication required' });
    const parsed = changeTimerSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'Invalid timer' });
    const pause = req.params.action === 'pause';

    try {
      const [timer] = await db
        .update(workLogTimers)
        .set(pause ? { pausedAt: sql`clock_timestamp()` } : {
          pausedAt: null,
          pausedMilliseconds: sql`${workLogTimers.pausedMilliseconds} +
            ROUND(EXTRACT(EPOCH FROM (clock_timestamp() - ${workLogTimers.pausedAt})) * 1000)::bigint`,
        })
        .where(and(
          eq(workLogTimers.userId, req.user.id),
          eq(workLogTimers.id, parsed.data.timerId),
          pause ? sql`${workLogTimers.pausedAt} IS NULL` : sql`${workLogTimers.pausedAt} IS NOT NULL`
        ))
        .returning();
      if (!timer) return res.status(409).json({ error: 'The timer has changed. Try again.' });
      res.json({ timer });
    } catch (error) {
      logger.error('Error updating work log timer:', error);
      res.status(500).json({ error: 'Failed to update work log timer' });
    }
  }
);

// Stop the clock and turn the elapsed time into a work log entry
router.post(
  '/timer/stop',
  requirePermission(PERMISSIONS.WORK_LOGS_ADD),
  async (req, res) => {
    if (!req.user?.id) {
      return res.status(400).json({ error: 'User context missing' });
    }
    const result = stopTimerSchema.safeParse(req.body ?? {});
    if (!result.success)
      return res.status(400).json({ error: result.error.message });

    try {
      // The Neon HTTP driver has no interactive transactions. This one statement
      // locks the active timer, writes its log entry, and removes the timer
      // atomically, so an insert failure can never discard tracked time.
      const [timerResult] = await executeRawSql<{
        log: typeof workLogs.$inferSelect;
        elapsedSeconds: number;
        capped: boolean;
      }>(sql`
        WITH active_timer AS (
          SELECT id, started_at, description, paused_at, paused_milliseconds
          FROM work_log_timers
          WHERE user_id = ${req.user.id}
            AND (${result.data.timerId ?? null}::int IS NULL OR id = ${result.data.timerId ?? null})
          FOR UPDATE
        ),
        elapsed AS (
          SELECT id, started_at, description, GREATEST(0,
            EXTRACT(EPOCH FROM (COALESCE(paused_at, clock_timestamp()) - started_at))
              - paused_milliseconds / 1000.0
          ) AS seconds
          FROM active_timer
        ),
        timer_duration AS (
          SELECT id, started_at, description, ROUND(seconds)::integer AS elapsed_seconds,
            GREATEST(1, ROUND(seconds / 60.0))::integer AS raw_minutes
          FROM elapsed
        ),
        created_log AS (
          INSERT INTO work_logs (
            user_id,
            description,
            hours,
            minutes,
            work_date
          )
          SELECT
            ${req.user.id},
            COALESCE(
              NULLIF(BTRIM(${result.data.description ?? ''}), ''),
              NULLIF(BTRIM(description), ''),
              'Work logged'
            ),
            (LEAST(1440, raw_minutes) / 60)::integer,
            (LEAST(1440, raw_minutes) % 60)::integer,
            date_trunc(
              'day',
              started_at AT TIME ZONE 'America/New_York'
            ) + INTERVAL '12 hours'
          FROM timer_duration
          RETURNING *
        ),
        deleted_timer AS (
          DELETE FROM work_log_timers
          WHERE id IN (SELECT id FROM timer_duration)
          RETURNING id
        )
        SELECT
          json_build_object(
            'id', created_log.id,
            'userId', created_log.user_id,
            'description', created_log.description,
            'hours', created_log.hours,
            'minutes', created_log.minutes,
            'workDate', created_log.work_date,
            'createdAt', created_log.created_at,
            'status', created_log.status,
            'approvedBy', created_log.approved_by,
            'approvedAt', created_log.approved_at,
            'visibility', created_log.visibility,
            'sharedWith', created_log.shared_with,
            'department', created_log.department,
            'teamId', created_log.team_id,
            'payBatchId', created_log.pay_batch_id,
            'excludedFromPayroll', created_log.excluded_from_payroll
          ) AS log,
          timer_duration.elapsed_seconds AS "elapsedSeconds",
          (timer_duration.raw_minutes > 1440) AS capped
        FROM created_log
        CROSS JOIN timer_duration
      `);

      if (!timerResult) {
        return res.status(404).json({ error: 'No timer is running' });
      }

      res.status(201).json(timerResult);
    } catch (error) {
      logger.error('Error stopping work log timer:', error);
      res.status(500).json({ error: 'Failed to stop work log timer' });
    }
  }
);

// Throw away a running timer without logging anything
router.delete(
  '/timer',
  requirePermission(PERMISSIONS.WORK_LOGS_ADD),
  async (req, res) => {
    if (!req.user?.id) {
      return res.status(400).json({ error: 'User context missing' });
    }
    const parsed = stopTimerSchema.pick({ timerId: true }).safeParse(req.body ?? {});
    if (!parsed.success) return res.status(400).json({ error: 'Invalid timer' });
    try {
      const timerId = parsed.data.timerId;
      const [discarded] = await db.delete(workLogTimers).where(and(
        eq(workLogTimers.userId, req.user.id),
        timerId == null ? undefined : eq(workLogTimers.id, timerId)
      )).returning({ id: workLogTimers.id });
      if (timerId != null && !discarded) return res.status(409).json({ error: 'The timer has changed. Try again.' });
      res.status(204).send();
    } catch (error) {
      logger.error('Error discarding work log timer:', error);
      res.status(500).json({ error: 'Failed to discard work log timer' });
    }
  }
);

// Update a work log (own entries, or any if the user has edit-all)
router.put('/:id', async (req, res) => {
  if (!req.user) {
    return res.status(401).json({ error: 'Authentication required' });
  }

  const logId = parseInt(req.params.id);
  if (isNaN(logId)) return res.status(400).json({ error: 'Invalid log ID' });

  const result = insertWorkLogSchema.safeParse(req.body);
  if (!result.success)
    return res.status(400).json({ error: result.error.message });

  try {
    const existing = await db
      .select({ ...getTableColumns(workLogs), payBatchStatus: workLogPayBatches.status })
      .from(workLogs)
      .leftJoin(workLogPayBatches, eq(workLogPayBatches.id, workLogs.payBatchId))
      .where(eq(workLogs.id, logId));
    const currentLog = existing[0];
    if (!currentLog) {
      return res.status(404).json({ error: 'Work log not found' });
    }

    let currentUser = req.user;
    if (req.user.id) {
      try {
        const freshUser = await storage.getUser(req.user.id);
        if (freshUser && freshUser.isActive) {
          currentUser = freshUser;
        } else {
          return res
            .status(401)
            .json({ error: 'User account not found or inactive' });
        }
      } catch (dbError) {
        logger.error('Database error verifying work log edit permissions:', dbError);
        return res
          .status(500)
          .json({ error: 'Unable to verify user permissions' });
      }
    }

    if (isWorkLogLocked(currentLog)) {
      return res.status(409).json({
        error:
          LOCKED_MESSAGE,
      });
    }

    if (!canEditWorkLog(currentUser, currentLog)) {
      return res
        .status(403)
        .json({ error: 'Insufficient permissions to edit this work log' });
    }

    // Editable only if not in a pay run or in a draft one (locked, see
    // lockEntryDraft). Moving the date past a draft run's period end takes
    // the entry out of that run, so the run never holds out-of-period hours.
    const workDate = new Date(result.data.workDate).toISOString();
    const changed = await executeRawSql<{ id: number }>(sql`
      WITH ${lockEntryDraft(logId)}
      UPDATE work_logs l
      SET description = ${result.data.description},
          hours = ${result.data.hours},
          minutes = ${result.data.minutes},
          work_date = ${workDate}::timestamptz,
          -- Stamp only a real change (compared with the row as it is now), so
          -- saving the edit form untouched doesn't mark the entry edited. The
          -- form re-sends the date at noon, so compare Eastern calendar days.
          edited_at = CASE
            WHEN l.description IS DISTINCT FROM ${result.data.description}
              OR l.hours IS DISTINCT FROM ${result.data.hours}
              OR l.minutes IS DISTINCT FROM ${result.data.minutes}
              OR (l.work_date AT TIME ZONE 'America/New_York')::date
                 IS DISTINCT FROM (${workDate}::timestamptz AT TIME ZONE 'America/New_York')::date
            THEN now() ELSE l.edited_at END,
          pay_batch_id = CASE
            WHEN l.pay_batch_id IS NOT NULL
             AND (${workDate}::timestamptz AT TIME ZONE 'America/New_York')::date
                 > (SELECT period_end FROM lk)
            THEN NULL ELSE l.pay_batch_id END
      WHERE l.id = ${logId}
        AND (l.pay_batch_id IS NULL OR l.pay_batch_id IN (SELECT id FROM lk))
      RETURNING l.id
    `);
    if (!changed.length) {
      return res.status(409).json({ error: LOCKED_MESSAGE });
    }
    const [updated] = await db.select().from(workLogs).where(eq(workLogs.id, logId));
    res.json(updated);
  } catch (error) {
    logger.error('Error updating work log:', error);
    res.status(500).json({ error: 'Failed to update work log' });
  }
});

// Delete a work log (own or any if super admin)
router.delete(
  '/:id',
  requireOwnershipPermission(
    PERMISSIONS.WORK_LOGS_DELETE_OWN,
    PERMISSIONS.WORK_LOGS_DELETE_ALL,
    async (req) => {
      const logId = parseInt(req.params.id);
      const log = await db
        .select()
        .from(workLogs)
        .where(eq(workLogs.id, logId));
      return log[0]?.userId || null;
    }
  ),
  async (req, res) => {
    const logId = parseInt(req.params.id);
    logger.log('[WORK LOGS DELETE] Attempting to delete log ID:', logId);

    if (isNaN(logId)) return res.status(400).json({ error: 'Invalid log ID' });

    try {
      logger.log('[WORK LOGS DELETE] Deleting log...');
      // The guard keeps an entry in an approved pay run (locked) from being
      // deleted even if the run was approved between any check and this statement.
      const deleted = await executeRawSql<{ id: number }>(sql`
        WITH ${lockEntryDraft(logId)}
        DELETE FROM work_logs l
        WHERE l.id = ${logId}
          AND (l.pay_batch_id IS NULL OR l.pay_batch_id IN (SELECT id FROM lk))
        RETURNING l.id
      `);
      if (deleted.length === 0) {
        const [stillThere] = await db
          .select({ id: workLogs.id })
          .from(workLogs)
          .where(eq(workLogs.id, logId));
        if (stillThere) {
          return res.status(409).json({ error: LOCKED_MESSAGE });
        }
        return res.status(404).json({ error: 'Work log not found' });
      }
      logger.log('[WORK LOGS DELETE] Successfully deleted log ID:', logId);

      res.status(204).send();
    } catch (error) {
      logger.error('[WORK LOGS DELETE] Error:', error);
      logger.error('[WORK LOGS DELETE] Stack trace:', (error as Error).stack);
      res.status(500).json({ error: 'Failed to delete work log' });
    }
  }
);

export default router;
