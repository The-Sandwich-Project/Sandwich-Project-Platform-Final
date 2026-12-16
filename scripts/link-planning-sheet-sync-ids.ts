/**
 * One-time backfill: link existing events to their planning-sheet rows' IDs
 * (event_requests.planning_sheet_sync_id).
 *
 * New pushes and imports link events as they go. This catches up the events
 * that were already on the sheet: for each event with no row ID yet, it finds
 * its row on the current tab by group name + date (the same rules the push
 * uses, including the start-time tie-break) and stores that row's sync_id.
 *
 * It never writes to the sheet. Rows that have no ID yet are listed: run the
 * sheet's ID backfill first, or let the next push from the app stamp them.
 *
 *   npm run planning:link-sync-ids -- --dry-run   # preview: changes nothing
 *   npm run planning:link-sync-ids -- --apply     # store the links
 *
 * Database: TARGET_DATABASE_URL (or --url). Never DATABASE_URL: in the Replit
 * workspace that's the dev database. Run --dry-run against a Neon branch of
 * production first. The sheet: PLANNING_SHEET_ID, PLANNING_SHEET_WORKSHEET_NAME
 * and the Google service-account secrets, as the app uses. (Loading the app's
 * sheet code also needs DATABASE_URL set, which the workspace always has; this
 * script doesn't use it.)
 *
 * Re-running is harmless: linked events are skipped.
 */
import pg from 'pg';
import { getPlanningSheetService, parsePlanningSheetDate, parsePlanningSheetTime } from '../server/planning-sheet-sync-service';
import { normalizeSyncId } from '../server/services/planning-sheet-headers';
import { pickPlanningRowForEvent } from '../server/services/planning-sheet-sync-match';

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

const normName = (v: unknown) => String(v ?? '').toLowerCase().replace(/\s+/g, ' ').trim();
const dayKey = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

async function main() {
  const dryRun = process.argv.includes('--dry-run');
  const apply = process.argv.includes('--apply');
  if (dryRun === apply) {
    console.error('Pass exactly one of --dry-run (preview) or --apply (save).');
    process.exit(1);
  }
  const url = arg('--url') || process.env.TARGET_DATABASE_URL;
  if (!url) {
    console.error('Set TARGET_DATABASE_URL (or pass --url).');
    process.exit(1);
  }
  let host = '(unparseable url)';
  try {
    host = new URL(url).hostname;
  } catch {
    /* keep placeholder */
  }

  const service = getPlanningSheetService();
  if (!service) {
    console.error('The planning sheet is not configured (PLANNING_SHEET_ID / Google credentials).');
    process.exit(1);
  }
  const yearHint = service.sheetYearHint();
  const rows = (await service.readPlanningSheet()).filter((r) => r.groupName.trim() && r.date.trim());
  console.log(`${dryRun ? 'DRY RUN (nothing will be saved)' : 'APPLYING'} on database host: ${host}`);
  console.log(`Sheet rows with a group name and date: ${rows.length}\n`);

  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    const linkedRes = await client.query(
      `SELECT planning_sheet_sync_id AS id FROM event_requests
        WHERE planning_sheet_sync_id IS NOT NULL AND deleted_at IS NULL`
    );
    const claimed = new Set<string>(linkedRes.rows.map((r: { id: string }) => r.id));

    const names = [...new Set(rows.map((r) => normName(r.groupName)))];
    const eventsRes = await client.query(
      `SELECT id, organization_name,
              COALESCE(scheduled_event_date, desired_event_date)::text AS day,
              event_start_time
         FROM event_requests
        WHERE planning_sheet_sync_id IS NULL
          AND deleted_at IS NULL
          AND status NOT IN ('declined', 'non_event')
          AND COALESCE(scheduled_event_date, desired_event_date) IS NOT NULL
          AND lower(regexp_replace(trim(organization_name), '\\s+', ' ', 'g')) = ANY($1)`,
      [names]
    );

    const rowDay = new Map(rows.map((r) => {
      const d = parsePlanningSheetDate(r.date, yearHint);
      return [r, d ? dayKey(d) : null] as const;
    }));

    type Plan = { eventId: number; group: string; day: string; rowIndex: number; syncId: string };
    const plans: Plan[] = [];
    const noRowId: { eventId: number; group: string; day: string; rowIndex: number }[] = [];
    let notOnTab = 0;

    for (const e of eventsRes.rows as { id: number; organization_name: string; day: string; event_start_time: string | null }[]) {
      const day = String(e.day).slice(0, 10);
      const start = parsePlanningSheetTime(String(e.event_start_time ?? ''));
      const { row } = pickPlanningRowForEvent({
        rows,
        storedSyncId: null,
        nameDateMatches: (r) => normName(r.groupName) === normName(e.organization_name) && rowDay.get(r) === day,
        disambiguate: (rs) => {
          if (start === null) return null;
          const m = rs.filter((r) => parsePlanningSheetTime(r.eventStartTime) === start);
          return m.length === 1 ? m[0] : null;
        },
        claimedByOthers: claimed,
      });
      if (!row) {
        notOnTab++;
        continue;
      }
      const syncId = normalizeSyncId(row.syncId);
      if (!syncId) {
        noRowId.push({ eventId: e.id, group: e.organization_name, day, rowIndex: row.rowIndex });
        continue;
      }
      plans.push({ eventId: e.id, group: e.organization_name, day, rowIndex: row.rowIndex, syncId });
    }

    // Two events matching the same row: link neither, a person should look.
    const byId = new Map<string, Plan[]>();
    for (const p of plans) byId.set(p.syncId, [...(byId.get(p.syncId) ?? []), p]);
    const clean = plans.filter((p) => byId.get(p.syncId)!.length === 1);
    const conflicts = plans.filter((p) => byId.get(p.syncId)!.length > 1);

    console.log(`Unlinked events for groups on this tab:   ${eventsRes.rows.length}`);
    console.log(`  will link (row has an ID):             ${clean.length}`);
    console.log(`  row found but it has no ID yet:        ${noRowId.length}`);
    console.log(`  two events match one row (skipped):    ${conflicts.length}`);
    console.log(`  no single matching row on this tab:    ${notOnTab}\n`);
    for (const p of clean.slice(0, 25)) {
      console.log(`  link  event ${p.eventId}  "${p.group}" ${p.day}  ->  row ${p.rowIndex} (${p.syncId})`);
    }
    if (clean.length > 25) console.log(`  ... and ${clean.length - 25} more`);
    for (const p of conflicts) {
      console.log(`  SKIP  event ${p.eventId}  "${p.group}" ${p.day}: row ${p.rowIndex} also matches another event`);
    }
    for (const p of noRowId.slice(0, 25)) {
      console.log(`  no ID event ${p.eventId}  "${p.group}" ${p.day}: row ${p.rowIndex} has a blank sync_id`);
    }
    if (noRowId.length > 25) console.log(`  ... and ${noRowId.length - 25} more with a blank sync_id`);

    if (apply) {
      let linked = 0;
      for (const p of clean) {
        // Only if still unlinked and nobody took the ID meanwhile (the UNIQUE
        // constraint backs this up).
        const res = await client.query(
          `UPDATE event_requests SET planning_sheet_sync_id = $1
            WHERE id = $2 AND planning_sheet_sync_id IS NULL
              AND NOT EXISTS (SELECT 1 FROM event_requests WHERE planning_sheet_sync_id = $1)`,
          [p.syncId, p.eventId]
        );
        linked += res.rowCount ?? 0;
      }
      console.log(`\nLinked ${linked} of ${clean.length} event(s).`);
    }
  } finally {
    await client.end();
  }
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });
