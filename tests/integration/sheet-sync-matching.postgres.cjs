// Runs the real Event Requests sheet sync (syncFromGoogleSheets) against an
// in-memory Postgres with fake sheet rows, to check how it decides a row is a
// request it already imported. The sheet has no ID column, so this matters
// whenever rows are inserted, sorted or deleted.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { build } = require('esbuild');
const { PGlite } = require('@electric-sql/pglite');
const { drizzle } = require('drizzle-orm/pglite');

async function loadTs(entry, externals) {
  const { outputFiles } = await build({
    entryPoints: [entry],
    bundle: true,
    packages: 'external',
    platform: 'node',
    format: 'cjs',
    write: false,
    plugins: [{
      name: 'fixtures',
      setup(builder) {
        builder.onResolve({ filter: /.*/ }, ({ path }) => (externals[path] ? { path, external: true } : undefined));
      },
    }],
  });
  const mod = { exports: {} };
  const req = (id) => (externals[id] ? externals[id] : require(id));
  new Function('require', 'module', 'exports', outputFiles[0].text)(req, mod, mod.exports);
  return mod.exports;
}

async function eventRequestsDdl() {
  const { eventRequests } = await loadTs('shared/schema.ts', {});
  const api = require('drizzle-kit/api');
  const statements = await api.generateMigration(api.generateDrizzleJson({}), api.generateDrizzleJson({ eventRequests }));
  return statements.filter((s) => !/FOREIGN KEY/i.test(s)).join(';\n');
}

const oldStyleHash = (email) =>
  `auto-${Buffer.from(email.trim().toLowerCase()).toString('base64').substring(0, 20).replace(/[^a-zA-Z0-9]/g, '')}`;

function sheetRow(rowIndex, { org, email, submittedOn, date, name = 'Pat Lee', message = 'We would love to help', hosted = 'Yes' }) {
  return {
    externalId: '', submittedOn, organizationName: org, contactName: name, email, phone: '404-555-0100',
    department: '', desiredEventDate: date, status: '', message, previouslyHosted: hosted, eventLocation: '',
    estimatedSandwiches: '', lastUpdated: '', duplicateCheck: '', notes: '', rowIndex,
  };
}

test('sheet sync matches rows by who submitted them and when, not by row number', async () => {
  const pg = new PGlite();
  try {
    await pg.exec(await eventRequestsDdl());
    const db = drizzle(pg);
    const { eventRequests } = await loadTs('shared/schema.ts', {});
    const quiet = { log() {}, info() {}, warn() {}, error() {}, debug() {} };
    const { EventRequestsGoogleSheetsService } = await loadTs('server/google-sheets-event-requests-sync.ts', {
      './db': { db },
      './audit-logger': { AuditLogger: { logEventRequestChange: async () => {} } },
      './utils/geocoding': { geocodeAddress: async () => null },
      './utils/production-safe-logger': { logger: quiet },
    });

    const service = new EventRequestsGoogleSheetsService({});
    service.sheets = {}; // skip Google auth; rows come from the test
    let sheet = [];
    service.readEventRequestsSheet = async () => sheet;
    const sync = async (rows) => { sheet = rows; return service.syncFromGoogleSheets(); };
    const events = async () => (await pg.query('SELECT id, organization_name o, email, desired_event_date::text d, google_sheet_row_id r FROM event_requests ORDER BY id')).rows;

    const first = { org: 'Oak Hill School', email: 'pat@oakhill.org', submittedOn: '11/20/2025 7:13:30', date: '12/7/2025' };
    const second = { ...first, submittedOn: '3/2/2026 9:05:00', date: '4/18/2026' };

    // A new row is imported once; syncing again changes nothing.
    assert.equal((await sync([sheetRow(12, first)])).created, 1);
    assert.equal((await sync([sheetRow(12, first)])).created, 0);
    // The form's answer is stored as the app's value, not the form's text.
    assert.equal((await pg.query('SELECT previously_hosted p FROM event_requests')).rows[0].p, 'yes');

    // The group's next request is inserted above the first one, so it now sits on
    // row 12 (the first request's old row number). It must be imported, not skipped.
    let result = await sync([sheetRow(12, second), sheetRow(13, first)]);
    assert.equal(result.created, 1, 'a returning group\'s new request on a reused row number is imported');
    assert.equal((await events()).length, 2);
    assert.ok((await events()).some((e) => e.d === '2026-04-18'));

    // Same organization and row number, different organization name: still a new
    // request (the guard that was already there).
    result = await sync([sheetRow(12, { ...first, org: 'Maple PTA', email: 'jo@maple.org' })]);
    assert.equal(result.created, 1);

    // An event stored under the OLD id format (email-only hash), as production's
    // older imports are. Its row moved and its date was edited on the sheet, so
    // the old-id fallback (which needs the date to match) and the row number both
    // miss it. Before this fix it was imported a second time.
    const legacy = { org: 'Grace Church', email: 'lee@grace.org', submittedOn: '12/1/2025 10:51:12', date: '12/18/2025' };
    const submittedAt = service.parseExcelDate(legacy.submittedOn, 'submission date', true);
    await db.insert(eventRequests).values({
      externalId: oldStyleHash(legacy.email), organizationName: legacy.org, email: legacy.email,
      firstName: 'Pat', lastName: 'Lee', status: 'scheduled', desiredEventDate: new Date('2025-12-18T00:00:00Z'),
      createdAt: submittedAt, googleSheetRowId: '5', createdBy: 'google_sheets_sync',
    });
    const before = (await events()).length;
    result = await sync([sheetRow(40, { ...legacy, date: '12/17/2025' })]);
    assert.equal(result.created, 0, 'the same submission under an old id is not imported again');
    assert.equal((await events()).length, before);

    // ...and the same submission stored 5 hours off (old UTC vs Eastern parsing) still matches.
    await db.insert(eventRequests).values({
      externalId: 'legacy_42', organizationName: 'Elm Scouts', email: 'kim@elm.org', firstName: 'Kim', lastName: 'Ray',
      status: 'new', createdAt: new Date(service.parseExcelDate('12/5/2025 14:32:00', 'x', true).getTime() - 5 * 3600 * 1000),
    });
    result = await sync([sheetRow(41, { org: 'Elm Scouts', email: 'kim@elm.org', name: 'Kim Ray', submittedOn: '12/5/2025 14:32:00', date: '3/24/2026' })]);
    assert.equal(result.created, 0);

    // Not over-matching: same organization and same time, different email -> a different person's request.
    result = await sync([sheetRow(42, { ...legacy, email: 'office@grace.org', name: 'Sam Fox', date: '1/10/2026' })]);
    assert.equal(result.created, 1);
    // Same organization and email, submitted a day later -> a separate request.
    result = await sync([sheetRow(43, { ...legacy, submittedOn: '12/2/2025 10:51:12', date: '1/24/2026' })]);
    assert.equal(result.created, 1);

    // Two real requests from one group two hours apart (e.g. two dates). Both rows
    // stay on the sheet; the second must be imported, now and on every later sync.
    const birch = { org: 'Birch Youth Group', email: 'ana@birch.org', name: 'Ana Cruz', submittedOn: '1/6/2026 9:00:00', date: '2/14/2026', message: 'Valentine sandwich drive' };
    const birch2 = { ...birch, submittedOn: '1/6/2026 11:00:00', date: '3/21/2026', message: 'Spring break sandwich drive' };
    assert.equal((await sync([sheetRow(50, birch)])).created, 1);
    assert.equal((await sync([sheetRow(50, birch), sheetRow(51, birch2)])).created, 1, 'a second request a few hours later is imported');
    assert.equal((await sync([sheetRow(50, birch), sheetRow(51, birch2)])).created, 0);
    // Even with the same message copied over, the first event belongs to row 50, so row 52 is its own request.
    const birch3 = { ...birch, submittedOn: '1/6/2026 12:30:00', date: '4/18/2026' };
    assert.equal((await sync([sheetRow(50, birch), sheetRow(51, birch2), sheetRow(52, birch3)])).created, 1);
    assert.equal((await pg.query("SELECT count(*)::int n FROM event_requests WHERE email = 'ana@birch.org'")).rows[0].n, 3);

    // A row with only a date or notes: the reader fills the name with a placeholder,
    // which doesn't count as a real name, so the row is skipped, not imported blank.
    const countBefore = (await events()).length;
    await sync([sheetRow(60, { org: '', email: '', name: 'Unknown Contact', submittedOn: '1/7/2026 8:00:00', date: '2/2/2026', message: 'notes only' })]);
    assert.equal((await events()).length, countBefore);
  } finally {
    await pg.close();
  }
});
