/**
 * One-off cleanup: delete social media graphic files in object storage that no
 * graphic points at any more.
 *
 * Before replacing/deleting a graphic cleaned up its file, every replaced or
 * deleted graphic left its file behind under `<PRIVATE_OBJECT_DIR>/promotion-graphics/`.
 * This lists those files, compares them with `promotion_graphics.image_url`,
 * and deletes the ones nothing uses.
 *
 * DEV AND PRODUCTION SHARE ONE BUCKET (.replit [objectStorage]) but not a
 * database, and dev started as a copy of production. A file counts as used if
 * ANY database you pass references it, so pass production AND dev:
 *
 *   npm run storage:cleanup-graphics -- --db "$PROD_URL" --db "$DATABASE_URL" --dry-run
 *   npm run storage:cleanup-graphics -- --db "$PROD_URL" --db "$DATABASE_URL" --apply --expect <N>
 *
 * --dry-run (the default) changes nothing: it lists each file it would delete,
 *   with size and upload date, and prints N.
 * --apply deletes them, and only if the count it finds right then equals
 *   --expect <N> from the dry run (so nothing new slips in between).
 * --min-age-days <d> (default 7) skips files newer than that: an upload whose
 *   row isn't written yet, and images still linked from recent notification emails.
 *
 * Refuses to run when: no --db is production (a *.neon.tech host); a database
 * has graphics but none of their files are in this bucket (wrong database or
 * bucket); or PRIVATE_OBJECT_DIR is unset. Must run in the Replit Shell (the
 * storage credentials come from Replit's sidecar).
 */
import pg from 'pg';
import { objectStorageClient } from '../server/objectStorage';

const PREFIX = 'promotion-graphics/';
const GCS_HOST = 'https://storage.googleapis.com/';

function argValues(name: string): string[] {
  const out: string[] = [];
  process.argv.forEach((a, i) => {
    if (a === name && process.argv[i + 1]) out.push(process.argv[i + 1]);
  });
  return out;
}
const has = (name: string) => process.argv.includes(name);

function fail(message: string): never {
  console.error(`\nREFUSING: ${message}\n`);
  process.exit(1);
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return '(unparseable url)';
  }
}

type BucketFile = { name: string; url: string; size: number; created: Date };

async function main() {
  const apply = has('--apply');
  if (apply && has('--dry-run')) fail('pass --dry-run or --apply, not both.');
  const expectRaw = argValues('--expect')[0];
  if (apply && expectRaw === undefined) {
    fail('--apply needs --expect <N>, the count the dry run printed.');
  }
  const minAgeDays = Number(argValues('--min-age-days')[0] ?? 7);
  if (!Number.isFinite(minAgeDays) || minAgeDays < 1) fail('--min-age-days must be at least 1.');

  const dbUrls = argValues('--db');
  if (dbUrls.length === 0) {
    fail('pass every database that uses this bucket with --db (production AND dev).');
  }
  if (!dbUrls.some((u) => hostOf(u).endsWith('.neon.tech'))) {
    fail('none of the --db URLs is production (a *.neon.tech host). Production must be included.');
  }

  const dir = (process.env.PRIVATE_OBJECT_DIR || '').replace(/^\/+|\/+$/g, '');
  if (!dir) fail('PRIVATE_OBJECT_DIR is not set (run this in the Replit Shell).');
  const [bucketName, ...dirParts] = dir.split('/');
  const objectPrefix = [...dirParts, PREFIX].filter(Boolean).join('/');

  console.log(`Mode:        ${apply ? 'APPLY (deletes files)' : 'dry run (changes nothing)'}`);
  console.log(`Bucket:      ${bucketName}`);
  console.log(`Folder:      ${objectPrefix}`);
  console.log(`Min age:     ${minAgeDays} days`);

  // 1. Every file in the folder.
  const [gcsFiles] = await objectStorageClient.bucket(bucketName).getFiles({ prefix: objectPrefix });
  const files: BucketFile[] = gcsFiles
    .filter((f) => !f.name.endsWith('/'))
    .map((f) => ({
      name: f.name,
      url: `${GCS_HOST}${bucketName}/${f.name}`,
      size: Number(f.metadata.size ?? 0),
      created: new Date(String(f.metadata.timeCreated ?? 0)),
    }));
  console.log(`Files found: ${files.length}\n`);

  // 2. Every file URL any database references.
  const referenced: string[] = [];
  for (const url of dbUrls) {
    const client = new pg.Client({ connectionString: url });
    await client.connect();
    try {
      const res = await client.query<{ image_url: string | null }>(
        'SELECT image_url FROM promotion_graphics'
      );
      const urls = res.rows.map((r) => r.image_url).filter((u): u is string => !!u);
      const inBucket = urls.filter((u) => files.some((f) => f.url === u)).length;
      console.log(`DB ${hostOf(url)}: ${urls.length} graphics, ${inBucket} with a file in this folder`);
      const ownUploads = urls.filter((u) => u.startsWith(`${GCS_HOST}${bucketName}/${objectPrefix}`));
      if (ownUploads.length > 0 && inBucket === 0) {
        fail(
          `${hostOf(url)} has ${ownUploads.length} graphics in this folder but none of their files exist. ` +
            'Wrong database or wrong bucket; not deleting anything.'
        );
      }
      referenced.push(...urls);
    } finally {
      await client.end();
    }
  }

  // 3. Unused = no database mentions it. Matching is deliberately loose (exact URL,
  // or the file's name appearing anywhere in a stored URL, raw or encoded) so an
  // oddly-stored URL keeps its file instead of losing it.
  const isReferenced = (f: BucketFile) => {
    const base = f.name.slice(f.name.lastIndexOf('/') + 1);
    const forms = [f.url, f.name, base, encodeURIComponent(base), encodeURI(base)];
    return referenced.some((u) => forms.some((form) => u.includes(form)));
  };
  const cutoff = Date.now() - minAgeDays * 24 * 60 * 60 * 1000;
  const unused = files.filter((f) => !isReferenced(f));
  const tooNew = unused.filter((f) => !(f.created.getTime() < cutoff));
  const toDelete = unused.filter((f) => f.created.getTime() < cutoff);

  const mb = (bytes: number) => (bytes / 1048576).toFixed(1) + ' MB';
  console.log(`\nIn use:              ${files.length - unused.length}`);
  console.log(`Unused but too new:  ${tooNew.length} (kept)`);
  console.log(`Unused, to delete:   ${toDelete.length} (${mb(toDelete.reduce((s, f) => s + f.size, 0))})\n`);
  for (const f of toDelete) {
    console.log(`  ${f.created.toISOString().slice(0, 10)}  ${mb(f.size).padStart(8)}  ${f.name}`);
  }

  if (!apply) {
    console.log(
      `\nDry run: nothing deleted. To delete these ${toDelete.length}, rerun with --apply --expect ${toDelete.length}`
    );
    return;
  }

  if (Number(expectRaw) !== toDelete.length) {
    fail(
      `expected ${expectRaw} files but found ${toDelete.length} now. Something changed since the dry run; run it again.`
    );
  }

  let deleted = 0;
  for (const f of toDelete) {
    try {
      await objectStorageClient.bucket(bucketName).file(f.name).delete({ ignoreNotFound: true });
      deleted++;
    } catch (error) {
      console.error(`  failed to delete ${f.name}:`, error instanceof Error ? error.message : error);
    }
  }
  console.log(`\nDeleted ${deleted} of ${toDelete.length} files.`);
  if (deleted < toDelete.length) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
