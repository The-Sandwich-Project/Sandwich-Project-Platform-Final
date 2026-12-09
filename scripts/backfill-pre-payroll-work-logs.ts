/**
 * One-time correction for Katie Long's work before October 25, 2026.
 * Set TARGET_DATABASE_URL to a verified database. After the schema migration,
 * run with --dry-run on a Neon branch of production and review the rows before
 * running with --apply on production. Both modes leave assigned hours alone.
 */
import pg from 'pg';

const matchingAccount = `
  SELECT min(u.id) AS id
  FROM users u
  WHERE lower(u.first_name) = 'katie' AND lower(u.last_name) = 'long'
    AND 'katie@thesandwichproject.org' IN (lower(u.email), lower(u.preferred_email))
    AND EXISTS (
      SELECT 1 FROM work_logs w
      WHERE w.user_id = u.id
        AND w.work_date >= (TIMESTAMP '2026-10-25 00:00:00' AT TIME ZONE 'America/New_York')
    )
  HAVING count(*) = 1
`;

const eligible = `
  log.user_id = katie.id
  AND log.pay_batch_id IS NULL
  AND NOT log.excluded_from_payroll
  AND log.work_date < (TIMESTAMP '2026-10-25 00:00:00' AT TIME ZONE 'America/New_York')
`;

const entryDetails = `
  log.id,
  to_char(log.work_date AT TIME ZONE 'America/New_York', 'YYYY-MM-DD') AS work_day,
  log.hours * 60 + log.minutes AS minutes
`;

async function main() {
  const dryRun = process.argv.includes('--dry-run');
  const apply = process.argv.includes('--apply');
  if (dryRun === apply) throw new Error('Pass exactly one of --dry-run or --apply.');
  const url = process.env.TARGET_DATABASE_URL;
  if (!url) throw new Error('Set TARGET_DATABASE_URL to the verified target database.');

  console.log(`${dryRun ? 'Dry run' : 'Apply'} on database host: ${new URL(url).hostname}`);
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    const target = await client.query(matchingAccount);
    if (target.rows.length !== 1) {
      throw new Error("Could not uniquely match Katie's account with work on or after the cutoff.");
    }

    const { rows } = await client.query(`
      WITH katie AS (${matchingAccount})
      ${dryRun
        ? `SELECT ${entryDetails} FROM work_logs AS log, katie WHERE ${eligible}`
        : `UPDATE work_logs AS log SET excluded_from_payroll = true
           FROM katie WHERE ${eligible} RETURNING ${entryDetails}`}
    `);
    rows.sort((a, b) => a.work_day.localeCompare(b.work_day) || a.id - b.id);
    console.table(rows);
    const minutes = rows.reduce((total, row) => total + row.minutes, 0);
    console.log(`${rows.length} entries, ${minutes} minutes ${dryRun ? 'eligible for exclusion' : 'excluded from payroll'}.`);
  } finally {
    await client.end();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
