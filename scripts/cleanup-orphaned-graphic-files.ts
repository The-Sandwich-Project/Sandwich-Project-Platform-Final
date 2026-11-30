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
 * --bucket-dir <dir> cleans that bucket/folder instead of this environment's
 *   PRIVATE_OBJECT_DIR (e.g. "/replit-objstore-.../.private"). The script refuses
 *   to clean a bucket that no graphic links point at, and prints where they do point.
 * --min-age-days <d> (default 7) skips files newer than that: an upload whose
 *   row isn't written yet, and images still linked from recent notification emails.
 *
 * Refuses to run when: no --db is production (a *.neon.tech host); no graphic
 * links into the bucket being cleaned (the app reads each file from the bucket in
 * its link, so that bucket would be a copy); none of the linked files exist there
 * (wrong bucket or no access); or there's no bucket to clean. Must run in the Replit Shell (the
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

  // Which bucket to clean: --bucket-dir, else this environment's PRIVATE_OBJECT_DIR.
  const dirArg = argValues('--bucket-dir')[0];
  const dir = (dirArg ?? process.env.PRIVATE_OBJECT_DIR ?? '').replace(/^\/+|\/+$/g, '');
  if (!dir) fail('PRIVATE_OBJECT_DIR is not set (run this in the Replit Shell) and no --bucket-dir given.');
  const [bucketName, ...dirParts] = dir.split('/');
  const objectPrefix = [...dirParts, PREFIX].filter(Boolean).join('/');
  const folderUrl = `${GCS_HOST}${bucketName}/${objectPrefix}`;

  console.log(`Mode:        ${apply ? 'APPLY (deletes files)' : 'dry run (changes nothing)'}`);
  console.log(`Bucket:      ${bucketName}${dirArg ? ' (from --bucket-dir)' : ' (from PRIVATE_OBJECT_DIR)'}`);
  console.log(`Folder:      ${objectPrefix}`);
  console.log(`Min age:     ${minAgeDays} days\n`);

  // 1. Every file URL any database references, and which buckets they point at.
  const referenced: string[] = [];
  const linksByBucket = new Map<string, number>();
  for (const url of dbUrls) {
    const client = new pg.Client({ connectionString: url });
    await client.connect();
    try {
      const res = await client.query<{ image_url: string | null }>(
        'SELECT image_url FROM promotion_graphics'
      );
      const urls = res.rows.map((r) => r.image_url).filter((u): u is string => !!u);
      const here = urls.filter((u) => u.startsWith(folderUrl)).length;
      console.log(`DB ${hostOf(url)}: ${urls.length} graphics, ${here} linking into this folder`);
      for (const u of urls) {
        const bucket = u.startsWith(GCS_HOST) ? u.slice(GCS_HOST.length).split('/')[0] : '(not a storage link)';
        linksByBucket.set(bucket, (linksByBucket.get(bucket) ?? 0) + 1);
      }
      referenced.push(...urls);
    } finally {
      await client.end();
    }
  }

  // The app serves each graphic from the bucket named in its link
  // (/api/objects/proxy), so a bucket no link points at is not one the app reads:
  // cleaning it would act on a copy, and only loose name matching would keep its
  // files. Stop and say where the links actually point.
  const linksHere = referenced.filter((u) => u.startsWith(folderUrl)).length;
  if (referenced.length > 0 && linksHere === 0) {
    const where = [...linksByBucket.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([b, n]) => `  ${b}: ${n} links`)
      .join('\n');
    fail(
      `no graphic links into ${bucketName}/${objectPrefix}. The links point at:\n${where}\n` +
        'To clean the bucket the app actually reads, rerun with --bucket-dir "/<that bucket>/.private".'
    );
  }

  // 2. Every file in the folder.
  const [gcsFiles] = await objectStorageClient.bucket(bucketName).getFiles({ prefix: objectPrefix });
  const files: BucketFile[] = gcsFiles
    .filter((f) => !f.name.endsWith('/'))
    .map((f) => ({
      name: f.name,
      url: `${GCS_HOST}${bucketName}/${f.name}`,
      size: Number(f.metadata.size ?? 0),
      created: new Date(String(f.metadata.timeCreated ?? 0)),
    }));
  console.log(`\nFiles found: ${files.length}`);
  const missing = referenced.filter((u) => u.startsWith(folderUrl) && !files.some((f) => f.url === u));
  if (missing.length > 0) {
    console.log(`Links with no file in this folder (shown blank in the app): ${new Set(missing).size}`);
  }
  if (linksHere > 0 && missing.length === linksHere) {
    fail('none of the files these graphics link to exist here. Wrong bucket or no access; not deleting anything.');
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
