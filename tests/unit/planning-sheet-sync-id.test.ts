import {
  newSheetRow,
  normalizeSyncId,
  resolvePlanningHeaders,
  SYNC_ID_LOGICAL_COLUMN,
} from '../../server/services/planning-sheet-headers';
import { pickPlanningRowForEvent, syncIdAction } from '../../server/services/planning-sheet-sync-match';

const A = '0f8fad5b-d9cb-469f-a165-70867728950e';
const B = '7c9e6679-7425-40de-944b-e07fc1f90ae7';

type Row = { rowIndex: number; groupName: string; date: string; syncId: string };
const row = (rowIndex: number, groupName: string, date: string, syncId = ''): Row => ({ rowIndex, groupName, date, syncId });

const pick = (rows: Row[], stored: string | null, opts: Partial<{ claimed: string[]; disambiguate: (r: Row[]) => Row | null }> = {}) =>
  pickPlanningRowForEvent({
    rows,
    storedSyncId: stored,
    nameDateMatches: (r) => r.groupName === 'Acme' && r.date === '3/5/27',
    disambiguate: opts.disambiguate ?? (() => null),
    claimedByOthers: new Set(opts.claimed ?? []),
  });

describe('normalizeSyncId', () => {
  it('accepts a UUID in any case, with spaces around it', () => {
    expect(normalizeSyncId(`  ${A.toUpperCase()} `)).toBe(A);
  });
  it('rejects anything else', () => {
    expect(normalizeSyncId('')).toBeNull();
    expect(normalizeSyncId('see notes')).toBeNull();
    expect(normalizeSyncId(42)).toBeNull();
    expect(normalizeSyncId(undefined)).toBeNull();
  });
});

describe('newSheetRow with a row ID', () => {
  const headers = ['Date', 'Group Name', 'Notes', 'sync_id'];
  it('writes the ID into the sync_id column of a new row', () => {
    const map = resolvePlanningHeaders(headers);
    const logical = new Array(29).fill('');
    logical[0] = '3/5/27';
    logical[2] = 'Acme';
    expect(newSheetRow(logical, map, A)).toEqual(['3/5/27', 'Acme', '', A]);
  });
  it('leaves sync_id blank without an ID, and does nothing when the sheet has no such column', () => {
    const logical = new Array(29).fill('');
    logical[SYNC_ID_LOGICAL_COLUMN] = 'never written from the logical row';
    expect(newSheetRow(logical, resolvePlanningHeaders(headers))[3]).toBe('');
    expect(newSheetRow(logical, resolvePlanningHeaders(['Date', 'Group Name']), A)).toEqual(['', '']);
  });
});

describe('pickPlanningRowForEvent', () => {
  it('finds the row by its ID even after the date and name changed', () => {
    const rows = [row(5, 'Acme', '3/5/27'), row(9, 'Acme Corp', '4/1/27', A.toUpperCase())];
    expect(pick(rows, A)).toEqual({ row: rows[1], via: 'sync_id' });
  });
  it('falls back to name + date when the stored ID is not on this tab', () => {
    const rows = [row(5, 'Acme', '3/5/27', B)];
    expect(pick(rows, A)).toEqual({ row: rows[0], via: 'name_date' });
  });
  it('never takes a row another event is linked to', () => {
    const rows = [row(5, 'Acme', '3/5/27', B)];
    expect(pick(rows, null, { claimed: [B] })).toEqual({ row: null, via: null });
  });
  it('takes the unclaimed row when another same-day row is claimed', () => {
    const rows = [row(5, 'Acme', '3/5/27', B), row(6, 'Acme', '3/5/27')];
    expect(pick(rows, null, { claimed: [B] }).row).toBe(rows[1]);
  });
  it('defers to the tie-break when several rows match, and gives up when it does', () => {
    const rows = [row(5, 'Acme', '3/5/27'), row(6, 'Acme', '3/5/27')];
    expect(pick(rows, null).row).toBeNull();
    expect(pick(rows, null, { disambiguate: (rs) => rs[1] }).row).toBe(rows[1]);
  });
  it('finds nothing when nothing matches', () => {
    expect(pick([row(5, 'Other', '3/5/27')], null)).toEqual({ row: null, via: null });
  });
});

describe('syncIdAction', () => {
  it('stamps a row without an ID', () => {
    expect(syncIdAction('', null)).toEqual({ kind: 'stamp' });
    expect(syncIdAction('  ', A)).toEqual({ kind: 'stamp' });
  });
  it("adopts the row's ID when the event has none or a different one", () => {
    expect(syncIdAction(A, null)).toEqual({ kind: 'adopt', id: A });
    expect(syncIdAction(A.toUpperCase(), B)).toEqual({ kind: 'adopt', id: A });
  });
  it('does nothing when they already match', () => {
    expect(syncIdAction(A.toUpperCase(), A)).toEqual({ kind: 'none' });
  });
});
