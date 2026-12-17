/**
 * Event Requests Google Sheet import safeguards:
 *   - an unrecognized header row stops the sync (it used to guess fixed column
 *     positions and import misaligned data that was never corrected)
 *   - every data row is read (the range used to stop at row 1000)
 *   - rows with no organization, email or name are skipped and counted
 *   - rows that fail to save are counted in the result, not only logged
 */
const quiet = { log: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
jest.mock('../../server/db', () => ({ db: {} }));
jest.mock('../../server/storage-wrapper', () => ({ storage: {} }));
jest.mock('../../server/storage', () => ({ storage: {} }));
jest.mock('../../server/utils/production-safe-logger', () => ({ logger: quiet }));
jest.mock('../../server/audit-logger', () => ({ AuditLogger: { logEventRequestChange: jest.fn() } }));
jest.mock('../../server/utils/geocoding', () => ({ geocodeAddress: jest.fn() }));

import {
  assertRecognizedHeaders,
  describeSheetSyncResult,
  eventSheetDataRange,
  isImportableSheetRow,
  mapEventSheetColumns,
  SheetHeaderError,
} from '../../server/utils/event-sheet-columns';
import { EventRequestsGoogleSheetsService } from '../../server/google-sheets-event-requests-sync';

const GOOD_HEADERS = [
  'Submitted On', 'Name', 'Your Email', 'Phone Number', 'Group/Organization Name',
  'Department/Team', 'Proposed Event Date', 'Message', 'Previously Hosted', 'Status',
];

describe('mapEventSheetColumns', () => {
  it('maps known headers case-insensitively, ignoring surrounding spaces', () => {
    const m = mapEventSheetColumns(['  SUBMITTED ON ', 'name', 'Email Address', 'Organization']);
    expect(m).toMatchObject({ submittedOn: 0, name: 1, email: 2, organizationName: 3 });
    expect(m.phone).toBe(-1);
  });

  it('keeps the previous behavior when two columns share a header: the later one wins', () => {
    expect(mapEventSheetColumns(['Email', 'Email']).email).toBe(1);
  });

  it('ignores blank and non-text header cells', () => {
    const m = mapEventSheetColumns(['', null, 42, 'Name']);
    expect(m.name).toBe(3);
  });
});

describe('assertRecognizedHeaders', () => {
  it('accepts the real header row', () => {
    expect(() => assertRecognizedHeaders(mapEventSheetColumns(GOOD_HEADERS), GOOD_HEADERS)).not.toThrow();
  });

  it('stops on a header row it does not know, and names the headers it saw', () => {
    const renamed = ['When', 'Who', 'Contact', 'Org', 'Day'];
    const run = () => assertRecognizedHeaders(mapEventSheetColumns(renamed), renamed);
    expect(run).toThrow(SheetHeaderError);
    expect(run).toThrow(/nothing was imported/);
    expect(run).toThrow(/"When", "Who", "Contact", "Org", "Day"/);
  });

  it('stops on an empty header row', () => {
    expect(() => assertRecognizedHeaders(mapEventSheetColumns([]), [])).toThrow(/\(none\)/);
  });
});

describe('eventSheetDataRange', () => {
  it('reads to the last row, with no row cap', () => {
    expect(eventSheetDataRange('Form Responses')).toBe('Form Responses!A2:AZ');
  });
});

describe('isImportableSheetRow', () => {
  it('needs at least one of organization, email or name', () => {
    expect(isImportableSheetRow({ organizationName: '  ', email: '', contactName: '' })).toBe(false);
    expect(isImportableSheetRow({ organizationName: 'Acme' })).toBe(true);
    expect(isImportableSheetRow({ email: 'a@b.org' })).toBe(true);
    expect(isImportableSheetRow({ contactName: 'Pat' })).toBe(true);
  });
  it('does not count the reader\'s "Unknown Contact" placeholder as a name', () => {
    expect(isImportableSheetRow({ organizationName: '', email: '', contactName: 'Unknown Contact' })).toBe(false);
    expect(isImportableSheetRow({ organizationName: 'Acme', contactName: 'Unknown Contact' })).toBe(true);
  });
});

describe('describeSheetSyncResult', () => {
  it('keeps the old message when nothing was left behind', () => {
    expect(describeSheetSyncResult({ created: 2, existing: 5, unusable: 0, failed: 0 })).toBe(
      'Successfully synced from Google Sheets: 2 created, 5 skipped (existing)',
    );
  });

  it('reports skipped and failed rows', () => {
    const msg = describeSheetSyncResult({ created: 1, existing: 0, unusable: 2, failed: 3 });
    expect(msg).toContain('2 skipped (no organization, email or name)');
    expect(msg).toContain('3 FAILED to save');
  });
});

// The real reader, with a fake Google Sheets client.
describe('readEventRequestsSheet', () => {
  function fakeThis(headers: string[], rows: string[][]) {
    const get = jest.fn(async ({ range }: { range: string }) => ({
      data: { values: range.endsWith('A1:AZ1') ? [headers] : rows },
    }));
    return {
      ctx: Object.assign(Object.create(EventRequestsGoogleSheetsService.prototype), {
        sheets: { spreadsheets: { values: { get } } },
        spreadsheetId: 'sheet-1',
        worksheetName: 'Responses',
      }),
      get,
    };
  }
  const read = (ctx: unknown) => (EventRequestsGoogleSheetsService.prototype as any).readEventRequestsSheet.call(ctx);

  it('refuses to read data rows when the headers are not recognized (no fixed-position guess)', async () => {
    const { ctx, get } = fakeThis(['When', 'Who', 'Contact'], [['2026-12-01', 'Pat', 'pat@example.org']]);
    await expect(read(ctx)).rejects.toThrow(SheetHeaderError);
    // only the header row was requested
    expect(get).toHaveBeenCalledTimes(1);
  });

  it('requests every data row (no 1000-row cap) and maps by header', async () => {
    const row = ['12/1/2026', 'Pat Lee', 'pat@example.org', '555-0100', 'Acme', '', '1/10/2027', 'Hi', 'No', ''];
    const { ctx, get } = fakeThis(GOOD_HEADERS, [row]);
    const rows = await read(ctx);
    expect(get.mock.calls[1][0].range).toBe('Responses!A2:AZ');
    expect(rows[0]).toMatchObject({ organizationName: 'Acme', email: 'pat@example.org' });
  });
});
