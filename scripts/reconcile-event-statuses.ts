/**
 * Find event requests whose status is blank, retired or unrecognized, propose
 * a current status for each from the app's existing rules, and (only after a
 * person has reviewed and approved each one) move them, with an audit_logs
 * entry per event.
 *
 * Why these rows matter: the Event Requests "All" count includes every
 * non-deleted event, but a status tab only lists the statuses it knows. An
 * event with status '' or 'contact_completed' was in All and in no tab, so
 * the tabs added up to less than All. The page now shows them in a "Needs
 * review" tab; this script is how to clear them in bulk.
 *
 * Step 1, read-only report (changes nothing). Writes a review file:
 *
 *   TARGET_DATABASE_URL=... npm run statuses:reconcile -- --report --out status-review.json
 *
 *   Every row lists the stored status (JSON-quoted, so stray spaces show), the
 *   proposed status and the rule it comes from, notes to check, and
 *   "approved": false. Rows with no applicable rule have toStatus: null.
 *
 * Step 2, review: edit the file. For each event you agree with set
 *   "approved": true; change "toStatus" to any current status if the proposal
 *   is wrong, or fill it in where it's null. Leave the rest unapproved.
 *
 * Step 3, preview then apply the approved rows:
 *
 *   npm run statuses:reconcile -- --apply --mapping status-review.json --reviewed-by "Name" --dry-run
 *   npm run statuses:reconcile -- --apply --mapping status-review.json --reviewed-by "Name"
 *
 *   Each approved event is moved only if its status and dates are STILL the
 *   ones in the file (anything changed since the report is skipped and
 *   listed). The move follows the same rules as a status change in the app
 *   (planReviewedStatusMove in server/utils/legacy-status-mapping.ts):
 *   Declined/Cancelled/Non-Event need a reason or note and Scheduled needs an
 *   event date, or the event is skipped; Scheduled copies the desired date
 *   into an empty scheduled date, confirms it and shows it on the Volunteer
 *   Hub; plus the standby stamp/check-back date and "needs new date" marker.
 *   Each move writes an audit_logs row (table event_requests) with every
 *   changed field old -> new, the rule, and who reviewed it, so the event's
 *   history shows it. All moves run in one transaction.
 *
 * Per CLAUDE.md this is a script run on purpose, not a migrations/ file
 * (migrations run automatically on every boot). Run the report and a
 * --dry-run against a Neon branch of production first.
 *
 * The review file contains organization names: keep it out of git.
 */
import fs from 'node:fs';
import pg from 'pg';
import {
  EVENT_STATUSES,
  type EventStatus,
} from '@shared/event-status-workflow';
import {
  computeEventStatusCounts,
  STATUS_TAB_STATUSES,
  statusTabCount,
  type StatusTab,
} from '@shared/event-status-counts';
import {
  ASSIGNABLE_STATUSES,
  planReviewedStatusMove,
  proposeStatusMapping,
  statusNeedsMapping,
} from '../server/utils/legacy-status-mapping';

interface ReviewEntry {
  id: number;
  organizationName: string | null;
  fromStatus: string | null;
  scheduledEventDate: string | null;
  desiredEventDate: string | null;
  createdAt: string | null;
  statusChangedAt: string | null;
  toStatus: string | null;
  rule: string;
  notes: string[];
  approved: boolean;
}

interface ReviewFile {
  generatedAt: string;
  databaseHost: string;
  entries: ReviewEntry[];
}

/** Fields planReviewedStatusMove() can set -> event_requests column. */
const FIELD_COLUMNS: Record<string, string> = {
  needsNewDateSince: 'needs_new_date_since',
  standbyMarkedAt: 'standby_marked_at',
  standbyExpectedDate: 'standby_expected_date',
  scheduledEventDate: 'scheduled_event_date',
  isConfirmed: 'is_confirmed',
  showOnVolunteerHub: 'show_on_volunteer_hub',
  declinedAt: 'declined_at',
  cancelledAt: 'cancelled_at',
  nonEventAt: 'non_event_at',
};

/** Columns read under the row lock, as the camelCase fields the plan uses. */
const LOCKED_COLUMNS: Record<string, string> = {
  status: 'status',
  deletedAt: 'deleted_at',
  scheduledEventDate: 'scheduled_event_date',
  desiredEventDate: 'desired_event_date',
  isConfirmed: 'is_confirmed',
  showOnVolunteerHub: 'show_on_volunteer_hub',
  needsNewDateSince: 'needs_new_date_since',
  standbyMarkedAt: 'standby_marked_at',
  standbyExpectedDate: 'standby_expected_date',
  declinedAt: 'declined_at',
  cancelledAt: 'cancelled_at',
  nonEventAt: 'non_event_at',
  declinedReason: 'declined_reason',
  declinedNotes: 'declined_notes',
  cancelledReason: 'cancelled_reason',
  cancelledNotes: 'cancelled_notes',
  nonEventReason: 'non_event_reason',
  nonEventNotes: 'non_event_notes',
  planningNotes: 'planning_notes',
  schedulingNotes: 'scheduling_notes',
};

const FRIENDLY: Record<string, string> = {
  status: 'Status',
  needsNewDateSince: 'Needs New Date Since',
  standbyMarkedAt: 'Standby Marked At',
  standbyExpectedDate: 'Standby Check-back Date',
  scheduledEventDate: 'Scheduled Event Date',
  isConfirmed: 'Date Confirmed',
  showOnVolunteerHub: 'Show on Volunteer Hub',
  declinedAt: 'Declined At',
  cancelledAt: 'Cancelled At',
  nonEventAt: 'Non-Event At',
};

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

const iso = (d: Date | null) => (d ? new Date(d).toISOString() : null);

function hostOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return '(unparseable url)';
  }
}

async function report(client: pg.Client, host: string, outPath: string) {
  // Same set the app counts: not soft-deleted (getAllEventRequests).
  const all = (
    await client.query(
      `SELECT status FROM event_requests WHERE deleted_at IS NULL`
    )
  ).rows as Array<{ status: string | null }>;
  const counts = computeEventStatusCounts(all);

  console.log('Event Requests tab counts (non-deleted events):');
  console.log(`  All: ${counts.all}`);
  let tabSum = 0;
  for (const tab of Object.keys(STATUS_TAB_STATUSES) as StatusTab[]) {
    const n = statusTabCount(counts, tab);
    tabSum += n;
    console.log(`  ${tab.padEnd(12)} ${n}`);
  }
  console.log(`  Sum of status tabs: ${tabSum}`);
  console.log(
    `  Not in any status tab (now "Needs review"): ${counts.needs_review}`
  );
  console.log(
    `  Check: ${tabSum} + ${counts.needs_review} = ${tabSum + counts.needs_review} (All = ${counts.all})\n`
  );

  const rows = (
    await client.query(
      `SELECT id, organization_name, status, scheduled_event_date, desired_event_date,
              created_at, status_changed_at, message
         FROM event_requests
        WHERE deleted_at IS NULL
          AND (status IS NULL OR status <> ALL($1::text[]) OR status = 'rescheduled')
        ORDER BY status NULLS FIRST, id`,
      [EVENT_STATUSES as unknown as string[]]
    )
  ).rows as Array<{
    id: number;
    organization_name: string | null;
    status: string | null;
    scheduled_event_date: Date | null;
    desired_event_date: Date | null;
    created_at: Date | null;
    status_changed_at: Date | null;
    message: string | null;
  }>;

  const entries: ReviewEntry[] = rows
    .filter((r) => statusNeedsMapping(r.status))
    .map((r) => {
      const p = proposeStatusMapping({
        id: r.id,
        status: r.status,
        scheduledEventDate: r.scheduled_event_date,
        desiredEventDate: r.desired_event_date,
        message: r.message,
      });
      return {
        id: r.id,
        organizationName: r.organization_name,
        fromStatus: r.status,
        scheduledEventDate: iso(r.scheduled_event_date),
        desiredEventDate: iso(r.desired_event_date),
        createdAt: iso(r.created_at),
        statusChangedAt: iso(r.status_changed_at),
        toStatus: p.toStatus,
        rule: p.rule,
        notes: p.notes,
        approved: false,
      };
    });

  const byStatus = new Map<string, number>();
  for (const e of entries) {
    const k = JSON.stringify(e.fromStatus);
    byStatus.set(k, (byStatus.get(k) ?? 0) + 1);
  }
  console.log(
    `Events with a retired, blank or unrecognized status: ${entries.length}`
  );
  for (const [k, n] of byStatus) console.log(`  ${k}: ${n}`);
  console.log('');
  for (const e of entries) {
    console.log(
      `  #${e.id}  ${e.organizationName ?? '(no name)'}  status=${JSON.stringify(e.fromStatus)}  ` +
        `date=${(e.scheduledEventDate ?? e.desiredEventDate ?? '-').slice(0, 10)}  ` +
        `-> ${e.toStatus ?? 'NO PROPOSAL'}`
    );
    console.log(`      rule: ${e.rule}`);
    for (const n of e.notes) console.log(`      note: ${n}`);
  }

  const deleted = (
    await client.query(
      `SELECT count(*)::int AS n FROM event_requests
        WHERE deleted_at IS NOT NULL AND (status IS NULL OR status <> ALL($1::text[]))`,
      [EVENT_STATUSES as unknown as string[]]
    )
  ).rows[0].n as number;
  if (deleted)
    console.log(
      `\n(${deleted} soft-deleted events also have such a status; they aren't counted anywhere and aren't listed.)`
    );

  const file: ReviewFile = {
    generatedAt: new Date().toISOString(),
    databaseHost: host,
    entries,
  };
  fs.writeFileSync(outPath, JSON.stringify(file, null, 2) + '\n');
  console.log(
    `\nReview file written to ${outPath}. Nothing in the database was changed.`
  );
}

async function apply(
  client: pg.Client,
  mappingPath: string,
  reviewedBy: string,
  dryRun: boolean
) {
  const file = JSON.parse(fs.readFileSync(mappingPath, 'utf8')) as ReviewFile;
  const approved = file.entries.filter((e) => e.approved);
  console.log(
    `Review file: ${file.entries.length} entries, ${approved.length} approved.\n`
  );

  const problems: string[] = [];
  for (const e of approved) {
    if (!e.toStatus || !ASSIGNABLE_STATUSES.includes(e.toStatus as never)) {
      problems.push(
        `#${e.id}: toStatus ${JSON.stringify(e.toStatus)} is not a current status (${ASSIGNABLE_STATUSES.join(', ')})`
      );
    }
  }
  if (problems.length) {
    console.error('Fix these approved entries first (nothing was changed):');
    for (const p of problems) console.error(`  ${p}`);
    process.exit(1);
  }

  const now = new Date();
  const moved: string[] = [];
  const skipped: string[] = [];

  await client.query('BEGIN');
  try {
    for (const e of approved) {
      const cur = (
        await client.query(
          `SELECT ${Object.entries(LOCKED_COLUMNS)
            .map(([field, col]) => `${col} AS "${field}"`)
            .join(', ')}
             FROM event_requests WHERE id = $1 FOR UPDATE`,
          [e.id]
        )
      ).rows[0] as
        | (Record<string, any> & {
            status: string | null;
            deletedAt: Date | null;
            scheduledEventDate: Date | null;
            desiredEventDate: Date | null;
          })
        | undefined;
      if (!cur) {
        skipped.push(`#${e.id}: no longer exists`);
        continue;
      }
      if (cur.deletedAt) {
        skipped.push(`#${e.id}: deleted since the report`);
        continue;
      }
      if (cur.status !== e.fromStatus) {
        skipped.push(
          `#${e.id}: status is now ${JSON.stringify(cur.status)}, not ${JSON.stringify(e.fromStatus)} as reviewed`
        );
        continue;
      }
      // Proposals can depend on the dates (rescheduled with/without a date,
      // "date has passed" notes), so a reviewed entry is stale if they moved.
      if (
        iso(cur.scheduledEventDate) !== e.scheduledEventDate ||
        iso(cur.desiredEventDate) !== e.desiredEventDate
      ) {
        skipped.push(`#${e.id}: its event date changed since the report`);
        continue;
      }

      // Same checks and side effects as a status change in the app
      // (planReviewedStatusMove mirrors PATCH /api/event-requests/:id).
      const plan = planReviewedStatusMove(
        cur as any,
        e.toStatus as EventStatus,
        now
      );
      if (!plan.ok) {
        skipped.push(`#${e.id}: ${plan.reason}`);
        continue;
      }
      const sets = ['status = $2', 'status_changed_at = $3', 'updated_at = $3'];
      const params: unknown[] = [e.id, e.toStatus, now];
      for (const [field, value] of Object.entries(plan.fields)) {
        const col = FIELD_COLUMNS[field];
        if (!col)
          throw new Error(
            `Unhandled field "${field}" from planReviewedStatusMove; update FIELD_COLUMNS.`
          );
        params.push(value);
        sets.push(`${col} = $${params.length}`);
      }
      await client.query(
        `UPDATE event_requests SET ${sets.join(', ')} WHERE id = $1`,
        params
      );

      // Same shape as AuditLogger.logEventRequestChange, so the event's
      // history shows every field that changed, old -> new.
      const show = (v: unknown) =>
        v instanceof Date ? v.toISOString() : (v ?? null);
      const changed: Record<string, unknown> = {
        status: e.toStatus,
        ...plan.fields,
      };
      const oldData: Record<string, unknown> = {};
      const newData: Record<string, unknown> = {};
      const changes = Object.entries(changed)
        .filter(
          ([field, value]) =>
            JSON.stringify(show(cur[field])) !== JSON.stringify(show(value))
        )
        .map(([field, value]) => {
          oldData[field] = show(cur[field]);
          newData[field] = show(value);
          const label = FRIENDLY[field] ?? field;
          return {
            field,
            friendlyName: label,
            oldValue: oldData[field],
            newValue: newData[field],
            description: `${label} changed from ${JSON.stringify(oldData[field])} to ${JSON.stringify(newData[field])}`,
          };
        });
      newData._auditMetadata = {
        changes,
        summary: `Status ${JSON.stringify(cur.status)} (retired/unrecognized) changed to "${e.toStatus}" by the reviewed status reconciliation`,
        totalChanges: changes.length,
        significantChanges: changes.map((c) => c.description),
        changeTimestamp: now.toISOString(),
        changedBy: reviewedBy,
        isCreate: false,
        additionalContext: {
          operation: 'status_reconciliation',
          reviewedBy,
          rule: e.rule,
          reviewFile: mappingPath,
          reviewGeneratedAt: file.generatedAt,
        },
      };
      await client.query(
        `INSERT INTO audit_logs (action, table_name, record_id, old_data, new_data, user_id, timestamp)
         VALUES ('EVENT_REQUEST_CHANGE', 'event_requests', $1, $2, $3, NULL, $4)`,
        [String(e.id), JSON.stringify(oldData), JSON.stringify(newData), now]
      );
      moved.push(
        `#${e.id}  ${e.organizationName ?? '(no name)'}  ${JSON.stringify(cur.status)} -> ${e.toStatus}`
      );
    }

    console.log(`${dryRun ? 'Would move' : 'Moved'} ${moved.length}:`);
    for (const m of moved) console.log(`  ${m}`);
    if (skipped.length) {
      console.log(
        `Skipped ${skipped.length} (changed since the report, or missing what the app requires):`
      );
      for (const s of skipped) console.log(`  ${s}`);
    }

    if (dryRun) {
      await client.query('ROLLBACK');
      console.log('\nDry run: rolled back, nothing changed.');
    } else {
      await client.query('COMMIT');
      console.log('\nCommitted. Each move has an audit_logs entry.');
    }
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  }
}

async function main() {
  const isReport = process.argv.includes('--report');
  const isApply = process.argv.includes('--apply');
  if (isReport === isApply) {
    console.error(
      'Pass exactly one of --report (read-only) or --apply --mapping <file> --reviewed-by "<name>" [--dry-run].'
    );
    process.exit(1);
  }
  const url = arg('--url') || process.env.TARGET_DATABASE_URL;
  if (!url) {
    console.error('Set TARGET_DATABASE_URL (or pass --url).');
    process.exit(1);
  }
  const host = hostOf(url);
  const dryRun = process.argv.includes('--dry-run');

  let mappingPath = '';
  let reviewedBy = '';
  if (isApply) {
    mappingPath = arg('--mapping') ?? '';
    reviewedBy = (arg('--reviewed-by') ?? '').trim();
    if (!mappingPath || !reviewedBy) {
      console.error(
        '--apply needs --mapping <review file> and --reviewed-by "<name>".'
      );
      process.exit(1);
    }
  }

  console.log(
    `${isReport ? 'REPORT (read-only)' : dryRun ? 'APPLY DRY RUN (rolled back)' : 'APPLYING'} on database host: ${host}\n`
  );

  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    if (isReport)
      await report(client, host, arg('--out') ?? 'event-status-review.json');
    else await apply(client, mappingPath, reviewedBy, dryRun);
  } finally {
    await client.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
