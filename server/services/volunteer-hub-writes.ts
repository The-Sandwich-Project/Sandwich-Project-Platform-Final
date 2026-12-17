import { eq } from 'drizzle-orm';
import { eventRequests, eventVolunteers } from '@shared/schema';
import { detailsPatchForIdChanges } from '@shared/assignment-details';

/**
 * The database writes behind Volunteer Hub signups and approvals. Each one
 * writes an event_volunteers row AND mirrors the person into the event's
 * assigned*Ids arrays, so the two must be saved together: call them inside
 * withTransaction() (server/db.ts) and pass its `tx`.
 *
 * The event row is locked (SELECT ... FOR UPDATE) before its arrays are read,
 * so two coordinators assigning people to the same event at the same moment
 * can't overwrite each other's additions.
 */

// Any Drizzle database or transaction handle (Neon HTTP, node-postgres, PGlite).
type Tx = any;

type ArrayField = 'assignedDriverIds' | 'assignedSpeakerIds' | 'assignedVolunteerIds';

/** Adds `userId` to the given arrays of one event. Returns false if the event doesn't exist. */
async function addToEventArrays(tx: Tx, eventId: number, userId: string, fields: ArrayField[]): Promise<boolean> {
  const [event] = await tx
    .select({
      assignedDriverIds: eventRequests.assignedDriverIds,
      assignedSpeakerIds: eventRequests.assignedSpeakerIds,
      assignedVolunteerIds: eventRequests.assignedVolunteerIds,
      tentativeDriverIds: eventRequests.tentativeDriverIds,
      tentativeSpeakerIds: eventRequests.tentativeSpeakerIds,
      tentativeVolunteerIds: eventRequests.tentativeVolunteerIds,
      driverDetails: eventRequests.driverDetails,
      speakerDetails: eventRequests.speakerDetails,
      volunteerDetails: eventRequests.volunteerDetails,
    })
    .from(eventRequests)
    .where(eq(eventRequests.id, eventId))
    .limit(1)
    .for('update');
  if (!event) return false;
  if (fields.length === 0) return true;

  const updates: Partial<Record<ArrayField, string[]>> = {};
  for (const field of fields) {
    updates[field] = Array.from(new Set([...((event[field] as string[] | null) || []), userId]));
  }
  // Event cards read the details maps, so the person goes there too
  // (shared/assignment-details.ts). The row is locked, so the map can't change meanwhile.
  await tx
    .update(eventRequests)
    .set({ ...updates, ...detailsPatchForIdChanges(event, updates) })
    .where(eq(eventRequests.id, eventId));
  return true;
}

export type NewSignupRow = typeof eventVolunteers.$inferInsert;

/**
 * Saves new signups (one row per role). When a coordinator assigns someone
 * (`mirrorToEvent`), also adds them to the event's driver / volunteer arrays.
 */
export async function createHubSignups(
  tx: Tx,
  opts: { eventId: number; userId: string; roles: string[]; rows: NewSignupRow[]; mirrorToEvent: boolean }
) {
  const created = await tx.insert(eventVolunteers).values(opts.rows).returning();
  if (opts.mirrorToEvent) {
    const fields: ArrayField[] = [];
    if (opts.roles.includes('driver')) fields.push('assignedDriverIds');
    // (Speaker role retired — no speaker branch here.)
    if (opts.roles.includes('general')) fields.push('assignedVolunteerIds');
    if (fields.length > 0) await addToEventArrays(tx, opts.eventId, opts.userId, fields);
  }
  return created;
}

/**
 * Sets a signup's status. When it's being assigned, first adds the person to
 * the event's array for their role. Returns null (and writes nothing) if the
 * event no longer exists.
 */
export async function setHubSignupStatus(
  tx: Tx,
  opts: {
    signup: { id: number; eventRequestId: number; role: string; volunteerUserId: string | null };
    assign: boolean;
    values: Partial<typeof eventVolunteers.$inferInsert>;
  }
) {
  if (opts.assign) {
    const field: ArrayField =
      opts.signup.role === 'driver'
        ? 'assignedDriverIds'
        : opts.signup.role === 'speaker'
          ? 'assignedSpeakerIds'
          : 'assignedVolunteerIds';
    const found = await addToEventArrays(tx, opts.signup.eventRequestId, opts.signup.volunteerUserId as string, [field]);
    if (!found) return null;
  }
  const [row] = await tx
    .update(eventVolunteers)
    .set(opts.values)
    .where(eq(eventVolunteers.id, opts.signup.id))
    .returning();
  return row;
}

const ALL_ARRAY_FIELDS: ArrayField[] = ['assignedDriverIds', 'assignedSpeakerIds', 'assignedVolunteerIds'];

function arrayFieldForRole(role: string): ArrayField {
  return role === 'driver' ? 'assignedDriverIds' : role === 'speaker' ? 'assignedSpeakerIds' : 'assignedVolunteerIds';
}

/**
 * Takes `userId` off every assigned*Ids array of one event and, when `addTo`
 * is given, puts them on that one. Same lock as addToEventArrays: the details
 * maps are rebuilt from the locked row, so a coordinator's notes saved a
 * moment earlier can't be overwritten with a stale copy.
 */
async function moveInEventArrays(tx: Tx, eventId: number, userId: string, addTo: ArrayField | null): Promise<void> {
  const [event] = await tx
    .select({
      assignedDriverIds: eventRequests.assignedDriverIds,
      assignedSpeakerIds: eventRequests.assignedSpeakerIds,
      assignedVolunteerIds: eventRequests.assignedVolunteerIds,
      tentativeDriverIds: eventRequests.tentativeDriverIds,
      tentativeSpeakerIds: eventRequests.tentativeSpeakerIds,
      tentativeVolunteerIds: eventRequests.tentativeVolunteerIds,
      driverDetails: eventRequests.driverDetails,
      speakerDetails: eventRequests.speakerDetails,
      volunteerDetails: eventRequests.volunteerDetails,
    })
    .from(eventRequests)
    .where(eq(eventRequests.id, eventId))
    .limit(1)
    .for('update');
  if (!event) return;

  const updates: Partial<Record<ArrayField, string[]>> = {};
  for (const field of ALL_ARRAY_FIELDS) {
    updates[field] = ((event[field] as string[] | null) || []).filter((id) => id !== userId);
  }
  if (addTo) updates[addTo] = [...(updates[addTo] as string[]), userId];
  await tx
    .update(eventRequests)
    .set({ ...updates, ...detailsPatchForIdChanges(event, updates) })
    .where(eq(eventRequests.id, eventId));
}

type HubSignupRef = { id: number; eventRequestId: number; status: string | null; volunteerUserId: string | null };

const isOnEvent = (signup: HubSignupRef) =>
  (signup.status === 'confirmed' || signup.status === 'assigned') && !!signup.volunteerUserId;

/**
 * Changes a signup's role. If the person is already on the event, moves them
 * to the new role's array in the same transaction.
 */
export async function changeHubSignupRole(
  tx: Tx,
  opts: { signup: HubSignupRef; newRole: string; values: Partial<typeof eventVolunteers.$inferInsert> }
) {
  if (isOnEvent(opts.signup)) {
    await moveInEventArrays(tx, opts.signup.eventRequestId, opts.signup.volunteerUserId as string, arrayFieldForRole(opts.newRole));
  }
  const [row] = await tx
    .update(eventVolunteers)
    .set(opts.values)
    .where(eq(eventVolunteers.id, opts.signup.id))
    .returning();
  return row;
}

/**
 * Removes a volunteer from an event: takes them off the event's arrays (if
 * they were on it) and updates the signup, in the same transaction.
 */
export async function removeHubSignup(
  tx: Tx,
  opts: { signup: HubSignupRef; values: Partial<typeof eventVolunteers.$inferInsert> }
) {
  if (isOnEvent(opts.signup)) {
    await moveInEventArrays(tx, opts.signup.eventRequestId, opts.signup.volunteerUserId as string, null);
  }
  const [row] = await tx
    .update(eventVolunteers)
    .set(opts.values)
    .where(eq(eventVolunteers.id, opts.signup.id))
    .returning();
  return row;
}
