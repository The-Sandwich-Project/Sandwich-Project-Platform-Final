/**
 * Storing a planning-sheet row ID on an event (event_requests.
 * planning_sheet_sync_id). Shared by the push, the sheet's Send/Update Row
 * endpoints, the in-app import and the backfill script.
 */
import { and, eq, isNotNull, isNull, ne } from 'drizzle-orm';
import { db } from '../db';
import { eventRequests } from '@shared/schema';
import { logger } from '../utils/production-safe-logger';
import { normalizeSyncId } from './planning-sheet-headers';

/**
 * Link `eventId` to the sheet row with this ID. Returns false (and logs) when
 * the ID isn't a row ID or another live event already holds it; a soft-deleted
 * event holding it gives it up, so a re-created event can take its row over.
 * Never touches updatedAt: this isn't an edit to the event.
 */
export async function storePlanningSheetSyncId(eventId: number, rawId: unknown): Promise<boolean> {
  const id = normalizeSyncId(rawId);
  if (!id) return false;
  try {
    const [holder] = await db
      .select({ id: eventRequests.id, deletedAt: eventRequests.deletedAt })
      .from(eventRequests)
      .where(and(eq(eventRequests.planningSheetSyncId, id), ne(eventRequests.id, eventId)))
      .limit(1);
    if (holder && !holder.deletedAt) {
      logger.warn(
        `[PlanningSheet] Row ID ${id} is already linked to event ${holder.id}; not linking it to event ${eventId}.`
      );
      return false;
    }
    if (holder) {
      await db
        .update(eventRequests)
        .set({ planningSheetSyncId: null })
        .where(and(eq(eventRequests.id, holder.id), isNotNull(eventRequests.deletedAt)));
    }
    await db.update(eventRequests).set({ planningSheetSyncId: id }).where(eq(eventRequests.id, eventId));
    return true;
  } catch (error) {
    // A unique violation here means another request linked it a moment ago.
    logger.warn(`[PlanningSheet] Could not link row ID ${id} to event ${eventId}:`, error);
    return false;
  }
}

/** The live event linked to this row ID, if any. */
export async function findEventIdBySyncId(rawId: unknown): Promise<number | null> {
  const id = normalizeSyncId(rawId);
  if (!id) return null;
  const [row] = await db
    .select({ id: eventRequests.id })
    .from(eventRequests)
    .where(and(eq(eventRequests.planningSheetSyncId, id), isNull(eventRequests.deletedAt)))
    .limit(1);
  return row?.id ?? null;
}
