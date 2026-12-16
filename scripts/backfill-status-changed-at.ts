/**
 * One-time backfill: fill status_changed_at on completed events that have none.
 *
 * The auto-complete jobs never set it, so most completed events have no
 * completion time (in production, 1,162 of 1,578 on 2026-12-16) and the weekly
 * digests' "completed this week" lists miss them. How each value is chosen is in
 * server/utils/status-changed-at-backfill.ts: the audit-log moment it became
 * completed when there is one, else 12:05am Eastern the day after the event.
 * Events with neither stay empty.
 *
 *   npm run statuses:backfill-changed-at -- --dry-run         # counts and samples, changes nothing
 *   npm run statuses:backfill-changed-at -- --apply           # fill them, and save an undo file
 *   npm run statuses:backfill-changed-at -- --undo <file>     # reverse an --apply
 *
 * Run it after the auto-complete fix (fix/autocomplete-skip-deleted) is
 * deployed; until then every night adds new completed events with no value.
 * Running it again is harmless: only empty values are filled.
 *
 * --apply fills everything in one transaction and commits only after the undo
 * file (status-changed-at-backfill-<time>.json, the ids and values actually
 * written) is saved, so there's never a change without its undo file. --undo
 * clears a value only where it still holds what the backfill wrote, so a real
 * status change made since is kept.
 *
 * Database: TARGET_DATABASE_URL (or --url). Per CLAUDE.md, run --dry-run against
 * a Neon branch of production first. Needs Postgres 16+ (IS JSON).
 */
import { readFileSync, writeFileSync } from 'node:fs';
import pg from 'pg';
import {
  applyStatusChangedAtBackfill,
  planStatusChangedAtBackfill,
  undoStatusChangedAtBackfill,
  type BackfillRow,
  type Query,
} from '../server/utils/status-changed-at-backfill';

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function main() {
  const dryRun = process.argv.includes('--dry-run');
  const apply = process.argv.includes('--apply');
  const undoFile = arg('--undo');
  if ([dryRun, apply, undoFile !== undefined].filter(Boolean).length !== 1) {
    console.error('Pass exactly one of --dry-run (preview), --apply (save) or --undo <file>.');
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
  const mode = dryRun ? 'DRY RUN (nothing will be saved)' : apply ? 'APPLYING' : 'UNDOING';
  console.log(`${mode} on database host: ${host}\n`);

  const client = new pg.Client({ connectionString: url });
  await client.connect();
  const query: Query = (text, params) => client.query(text, params as unknown[]);
  try {
    if (undoFile !== undefined) {
      const saved = JSON.parse(readFileSync(undoFile, 'utf8')) as { host: string; filled: BackfillRow[] };
      if (saved.host !== host) {
        console.error(`${undoFile} was written for ${saved.host}, not ${host}. Nothing changed.`);
        process.exit(1);
      }
      const cleared = await undoStatusChangedAtBackfill(query, saved.filled);
      console.log(`Cleared ${cleared} of ${saved.filled.length} value(s) from ${undoFile}.`);
      if (cleared < saved.filled.length) {
        console.log(`${saved.filled.length - cleared} kept: their status changed since the backfill.`);
      }
      return;
    }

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
    if (plan.rows.length === 0) {
      console.log('\nNothing to fill.');
      return;
    }

    const file = `status-changed-at-backfill-${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
    await client.query('BEGIN');
    try {
      const filled = await applyStatusChangedAtBackfill(query, plan.rows);
      writeFileSync(file, JSON.stringify({ host, filled }, null, 2));
      await client.query('COMMIT');
      console.log(`\nFilled ${filled.length} event(s). Undo file: ${file}`);
      if (filled.length < plan.rows.length) {
        console.log(`${plan.rows.length - filled.length} skipped: changed by someone since the plan was made.`);
      }
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    }
  } finally {
    await client.end();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
