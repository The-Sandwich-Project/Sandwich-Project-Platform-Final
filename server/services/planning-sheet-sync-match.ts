/**
 * Matching an app event to its planning-sheet row, by the row's ID first.
 *
 * Every planning-sheet row can carry a row ID (a UUID in the "sync_id"
 * column). The app stores that ID on the event (event_requests.
 * planning_sheet_sync_id), so the two stay matched when the group name or
 * date changes on either side. Name + date is only the fallback, for rows the
 * event isn't linked to yet; the push then adopts that row's ID.
 *
 * Pure (no DB, no Sheets) so the rules can be unit tested.
 */
import { normalizeSyncId } from './planning-sheet-headers';

export type SyncMatchVia = 'sync_id' | 'name_date';

export interface SyncMatchInput<R extends { syncId: string }> {
  rows: R[];
  /** The ID stored on the event, if any. */
  storedSyncId: string | null | undefined;
  /** Rows whose group name and date match the event. */
  nameDateMatches: (row: R) => boolean;
  /** Single out one row when several match by name + date (or return null). */
  disambiguate: (rows: R[]) => R | null;
  /** Row IDs already stored on OTHER (not deleted) events: never this event's row. */
  claimedByOthers: ReadonlySet<string>;
}

export function pickPlanningRowForEvent<R extends { syncId: string }>(
  input: SyncMatchInput<R>
): { row: R | null; via: SyncMatchVia | null } {
  const stored = normalizeSyncId(input.storedSyncId);
  if (stored) {
    const byId = input.rows.find((r) => normalizeSyncId(r.syncId) === stored);
    if (byId) return { row: byId, via: 'sync_id' };
    // Not on this tab (deleted, or the event was linked on another year's tab):
    // fall back to name + date, which may adopt a new row ID below.
  }

  const candidates = input.rows.filter((r) => {
    if (!input.nameDateMatches(r)) return false;
    const id = normalizeSyncId(r.syncId);
    return !id || !input.claimedByOthers.has(id);
  });
  if (candidates.length === 0) return { row: null, via: null };
  if (candidates.length === 1) return { row: candidates[0], via: 'name_date' };
  const one = input.disambiguate(candidates);
  return one ? { row: one, via: 'name_date' } : { row: null, via: null };
}

/**
 * What to do about the row's ID once the event's row is known.
 * - 'adopt': the row has an ID the event hasn't stored yet; store it.
 * - 'stamp': the row has no ID; write a new one into the cell and store it.
 * - 'none': already linked.
 */
export function syncIdAction(
  rowSyncId: string,
  storedSyncId: string | null | undefined
): { kind: 'adopt'; id: string } | { kind: 'stamp' } | { kind: 'none' } {
  const rowId = normalizeSyncId(rowSyncId);
  if (!rowId) return { kind: 'stamp' };
  if (rowId === normalizeSyncId(storedSyncId)) return { kind: 'none' };
  return { kind: 'adopt', id: rowId };
}
