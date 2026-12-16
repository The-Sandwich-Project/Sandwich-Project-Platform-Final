/**
 * One-time backfill: fill status_changed_at on completed events that have none.
 *
 * The auto-complete jobs never set it, so most completed events have no
 * completion time (in production, 1,144 of 1,537 when checked) and the weekly
 * digests' "completed this week" lists miss them. How each value is chosen is in
 * server/utils/status-changed-at-backfill.ts: the audit-log moment it became
 * completed when there is one, else 12:05am Eastern the day after the event.
 * Events with neither stay empty.
 *
 *   npm run statuses:backfill-changed-at -- --dry-run   # counts and samples, changes nothing
 *   npm run statuses:backfill-changed-at -- --apply     # fill them, and save an undo file
 *
 * Only empty values are filled, so re-running is harmless. --apply writes
 * status-changed-at-backfill-<time>.json (every id it filled); to undo, set
 * status_changed_at back to NULL for those ids.
 *
 * Database: TARGET_DATABASE_URL (or --url). Per CLAUDE.md, run --dry-run against
 * a Neon branch of production first. Needs Postgres 16+ (IS JSON).
 */
import { writeFileSync } from 'node:fs';
import pg from 'pg';
import {
  applyStatusChangedAtBackfill,
  planStatusChangedAtBackfill,
  type Query,
} from '../server/utils/status-changed-at-backfill';

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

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
  console.log(`${dryRun ? 'DRY RUN (nothing will be saved)' : 'APPLYING'} on database host: ${host}\n`);

  const client = new pg.Client({ connectionString: url });
  await client.connect();
  const query: Query = (text, params) => client.query(text, params as unknown[]);
  try {
    const plan = await planStatusChangedAtBackfill(query, new Date());
    const fromAudit = plan.rows.filter((r) => r.source === 'audit_log');
    const fromDate = plan.rows.filter((r) => r.source === 'event_date');
    console.log(`Completed events with no status_changed_at: ${plan.missing}`);
    console.log(`  from the audit log (when it became completed): ${fromAudit.length}`);
    console.log(`  from the event date (12:05am Eastern next day): ${fromDate.length}`);
    console.log(`  no audit entry and no date (left empty):        ${plan.noEvidence}`);

    const sample = [...fromAudit.slice(0, 5), ...fromDate.slice(-5)];
    if (sample.length) {
      console.log('\nSample (UTC):');
      for (const r of sample) console.log(`  #${r.id}  ${r.source.padEnd(10)}  ->  ${r.value.slice(0, 16)}`);
    }

    if (dryRun) {
      console.log(`\nNothing changed. Re-run with --apply to fill ${plan.rows.length} event(s).`);
      return;
    }
    const undoFile = `status-changed-at-backfill-${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
    // Written before the update, so the ids are on disk even if it fails partway.
    writeFileSync(undoFile, JSON.stringify({ host, filled: plan.rows }, null, 2));
    const filled = await applyStatusChangedAtBackfill(query, plan.rows);
    console.log(`\nFilled ${filled} event(s). Ids and values saved to ${undoFile}.`);
    if (filled < plan.rows.length) {
      console.log(`${plan.rows.length - filled} were skipped: changed by someone since the plan was made.`);
    }
  } finally {
    await client.end();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
