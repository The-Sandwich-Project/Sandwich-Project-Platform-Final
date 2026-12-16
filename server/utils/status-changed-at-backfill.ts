/**
 * Fills event_requests.status_changed_at for completed events that have none
 * (used by scripts/backfill-status-changed-at.ts; logic kept here so it can be
 * tested against a real Postgres).
 *
 * The nightly auto-complete job and the sheet sync's auto-complete never set
 * status_changed_at, so most completed events have no completion time and the
 * weekly digests' "completed this week" lists miss them. For each such event
 * the best evidence of when it became completed is, in order:
 *   1. audit_log: the latest audit_logs entry for the event whose new data says
 *      status "completed" (and whose old data didn't). That's the real moment.
 *   2. event_date: when auto-complete would have run, 12:05am Eastern the day
 *      after the scheduled (else desired) event date. Never before the event was
 *      created, and never after its updated_at (completing it updated the row,
 *      so it was completed by then) or now.
 * Events with neither stay empty and are only counted.
 *
 * Only empty values are filled, so running it again changes nothing.
 */

export type Query = (text: string, params?: unknown[]) => Promise<{ rows: any[] }>;

export type BackfillSource = 'audit_log' | 'event_date';

export interface BackfillRow {
  id: number;
  source: BackfillSource;
  /** UTC, as Postgres prints a timestamp without time zone */
  value: string;
}

export interface BackfillPlan {
  /** completed events with no status_changed_at */
  missing: number;
  rows: BackfillRow[];
  /** missing ones with no audit entry and no event date: left empty */
  noEvidence: number;
}

// audit_logs.new_data/old_data are free text, usually JSON. A CASE guards the
// cast so one non-JSON row can't make the whole query fail.
const statusIn = (column: string) =>
  `(CASE WHEN ${column} IS JSON OBJECT THEN ${column}::jsonb ->> 'status' END)`;

const PLAN_SQL = `
WITH completed_in_audit AS (
  SELECT DISTINCT ON (record_id) record_id, "timestamp" AS at
    FROM audit_logs
   WHERE table_name = 'event_requests'
     AND ${statusIn('new_data')} = 'completed'
     AND ${statusIn('old_data')} IS DISTINCT FROM 'completed'
   ORDER BY record_id, "timestamp" DESC
),
candidates AS (
  SELECT er.id,
         a.at AS audit_at,
         -- 12:05am Eastern on the day after the event, as UTC (the column is UTC without a zone)
         (((coalesce(er.scheduled_event_date, er.desired_event_date)::date + 1)::timestamp
             + interval '5 minutes') AT TIME ZONE 'America/New_York') AT TIME ZONE 'UTC' AS after_event,
         er.created_at,
         er.updated_at
    FROM event_requests er
    LEFT JOIN completed_in_audit a ON a.record_id = er.id::text
   WHERE er.status = 'completed'
     AND er.status_changed_at IS NULL
)
SELECT id,
       CASE WHEN audit_at IS NOT NULL THEN 'audit_log'
            WHEN after_event IS NOT NULL THEN 'event_date' END AS source,
       (CASE WHEN audit_at IS NOT NULL THEN audit_at
             WHEN after_event IS NOT NULL THEN
               -- least/greatest skip NULLs, so a missing created_at/updated_at just doesn't limit it
               greatest(least(after_event, updated_at, $1::timestamp), created_at)
        END)::text AS value
  FROM candidates
 ORDER BY id`;

/** What would be filled. Changes nothing. `now` is UTC. */
export async function planStatusChangedAtBackfill(query: Query, now: Date): Promise<BackfillPlan> {
  const result = await query(PLAN_SQL, [now.toISOString().replace('T', ' ').replace('Z', '')]);
  const rows: BackfillRow[] = [];
  let noEvidence = 0;
  for (const r of result.rows) {
    if (r.source && r.value) rows.push({ id: Number(r.id), source: r.source, value: r.value });
    else noEvidence++;
  }
  return { missing: result.rows.length, rows, noEvidence };
}

/**
 * Writes the plan in one statement. Only rows still completed and still empty
 * are touched, so an event someone changed since the plan was made keeps its
 * real value. Returns the rows actually filled (the only ones an undo may clear).
 */
export async function applyStatusChangedAtBackfill(query: Query, rows: BackfillRow[]): Promise<BackfillRow[]> {
  if (rows.length === 0) return [];
  const result = await query(
    `UPDATE event_requests er
        SET status_changed_at = v.value::timestamp
       FROM unnest($1::int[], $2::text[], $3::text[]) AS v(id, value, source)
      WHERE er.id = v.id
        AND er.status = 'completed'
        AND er.status_changed_at IS NULL
      RETURNING er.id, v.source, er.status_changed_at::text AS value`,
    [rows.map((r) => r.id), rows.map((r) => r.value), rows.map((r) => r.source)],
  );
  return result.rows
    .map((r) => ({ id: Number(r.id), source: r.source as BackfillSource, value: r.value as string }))
    .sort((a, b) => a.id - b.id);
}

/**
 * Reverses an apply: clears status_changed_at only where it still holds the
 * value the backfill wrote, so a real status change made since is kept.
 * Returns how many were cleared.
 */
export async function undoStatusChangedAtBackfill(query: Query, filled: BackfillRow[]): Promise<number> {
  if (filled.length === 0) return 0;
  const result = await query(
    `UPDATE event_requests er
        SET status_changed_at = NULL
       FROM unnest($1::int[], $2::text[]) AS v(id, value)
      WHERE er.id = v.id
        AND er.status_changed_at = v.value::timestamp
      RETURNING er.id`,
    [filled.map((r) => r.id), filled.map((r) => r.value)],
  );
  return result.rows.length;
}
