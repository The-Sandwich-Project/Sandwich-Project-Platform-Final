/**
 * Input checks for the routes that assign people and recipients to an event.
 * Before these, each route wrote whatever it was sent (validation audit
 * EF-21, EF-23, EF-24, EF-29 in docs/validation-audit/event-forms.md).
 */

export type InputResult<T> = { ok: true; value: T } | { ok: false; error: string };

/**
 * A list of assignee IDs (drivers, tentative drivers, recipients): trims each,
 * drops blanks, removes duplicates (first one kept, order preserved). Numbers
 * are accepted and stored as strings, as the columns are text arrays.
 * `null` means "clear the list". Anything that isn't a list is refused: a
 * string used to crash the route with a server error (500) instead of a clear
 * message.
 */
export function normalizeIdList(value: unknown, label: string): InputResult<string[]> {
  if (value === null) return { ok: true, value: [] };
  if (!Array.isArray(value)) {
    return { ok: false, error: `${label} must be a list` };
  }
  const seen = new Set<string>();
  const ids: string[] = [];
  for (const item of value) {
    let id: string;
    if (typeof item === 'string') id = item.trim();
    else if (typeof item === 'number' && Number.isFinite(item)) id = String(item);
    else return { ok: false, error: `${label} may only contain IDs (text or numbers)` };
    if (id === '' || seen.has(id)) continue;
    seen.add(id);
    ids.push(id);
  }
  return { ok: true, value: ids };
}

export interface RecipientAllocation {
  recipientId: string;
  recipientName: string;
  sandwichCount: number;
  sandwichType?: string;
  notes?: string;
}

/**
 * Sandwich counts per recipient. Each needs a recipient ID and a whole,
 * non-negative sandwich count (a numeric string like "40" is accepted, since
 * form inputs send text). Two entries for the same recipient and the same
 * sandwich type are refused: that's a double count, and which one is right
 * can't be guessed.
 */
export function normalizeRecipientAllocations(value: unknown): InputResult<RecipientAllocation[]> {
  if (value === null) return { ok: true, value: [] };
  if (!Array.isArray(value)) return { ok: false, error: 'recipientAllocations must be a list' };

  const seen = new Set<string>();
  const result: RecipientAllocation[] = [];
  for (const [i, raw] of value.entries()) {
    const where = `recipientAllocations[${i}]`;
    if (!raw || typeof raw !== 'object') return { ok: false, error: `${where} must be an object` };
    const entry = raw as Record<string, unknown>;

    const recipientId =
      typeof entry.recipientId === 'number' ? String(entry.recipientId) : String(entry.recipientId ?? '').trim();
    if (!recipientId) return { ok: false, error: `${where} needs a recipientId` };

    const rawCount = typeof entry.sandwichCount === 'string' ? entry.sandwichCount.trim() : entry.sandwichCount;
    const count = rawCount === '' || rawCount === undefined || rawCount === null ? 0 : Number(rawCount);
    if (!Number.isInteger(count) || count < 0) {
      return { ok: false, error: `${where}: sandwichCount must be a whole number, 0 or more (got ${JSON.stringify(entry.sandwichCount)})` };
    }

    const sandwichType = typeof entry.sandwichType === 'string' && entry.sandwichType.trim() ? entry.sandwichType.trim() : undefined;
    const key = `${recipientId}|${sandwichType ?? ''}`;
    if (seen.has(key)) {
      return {
        ok: false,
        error: `${where}: recipient ${recipientId}${sandwichType ? ` (${sandwichType})` : ''} is listed twice`,
      };
    }
    seen.add(key);

    result.push({
      recipientId,
      recipientName: typeof entry.recipientName === 'string' ? entry.recipientName : '',
      sandwichCount: count,
      ...(sandwichType ? { sandwichType } : {}),
      ...(typeof entry.notes === 'string' && entry.notes.trim() ? { notes: entry.notes } : {}),
    });
  }
  return { ok: true, value: result };
}

/**
 * Whether a volunteer may be signed up for this event on the Volunteer Hub.
 * Returns null when allowed, otherwise the HTTP status and message.
 *
 * - A deleted event: never (it used to accept sign-ups for deleted events).
 * - A volunteer signing up themselves: only a scheduled event that's on the
 *   hub, which is what the hub lists as open.
 * - A coordinator adding someone: scheduled events, and also completed ones
 *   (the hub shows the past month's completed events, to record who helped).
 * - Never cancelled, declined, not-an-event, or events still being planned.
 */
export function hubSignupBlockReason(
  event: { status?: string | null; deletedAt?: unknown; showOnVolunteerHub?: boolean | null },
  opts: { isAssigningOther: boolean },
): { status: number; error: string } | null {
  if (event.deletedAt) return { status: 404, error: 'Event not found' };

  const status = event.status ?? '';
  const open = status === 'scheduled' || status === 'rescheduled';
  if (opts.isAssigningOther) {
    if (open || status === 'completed') return null;
    return { status: 409, error: `Volunteers can't be added to an event that is "${status || 'unknown'}".` };
  }
  if (!open) {
    return { status: 409, error: `This event isn't open for sign-ups (status: "${status || 'unknown'}").` };
  }
  if (event.showOnVolunteerHub === false) {
    return { status: 409, error: "This event isn't open for sign-ups on the Volunteer Hub." };
  }
  return null;
}

export const EVENT_VOLUNTEER_STATUSES = ['pending', 'confirmed', 'declined', 'assigned'] as const;

/**
 * PATCH /api/event-requests/volunteers/:id used to write the request body
 * straight to the row: any role, any status, even a different event. Only
 * `status` (one of EVENT_VOLUNTEER_STATUSES) and `notes` can change here.
 */
export function pickVolunteerUpdate(body: unknown): InputResult<{ status?: string; notes?: string | null }> {
  if (!body || typeof body !== 'object') return { ok: false, error: 'Request body must be an object' };
  const input = body as Record<string, unknown>;

  const unsupported = Object.keys(input).filter((k) => k !== 'status' && k !== 'notes');
  if (unsupported.length > 0) {
    return { ok: false, error: `These fields can't be changed here: ${unsupported.join(', ')}` };
  }

  const update: { status?: string; notes?: string | null } = {};
  if (input.status !== undefined) {
    if (typeof input.status !== 'string' || !(EVENT_VOLUNTEER_STATUSES as readonly string[]).includes(input.status)) {
      return { ok: false, error: `status must be one of: ${EVENT_VOLUNTEER_STATUSES.join(', ')}` };
    }
    update.status = input.status;
  }
  if (input.notes !== undefined) {
    if (input.notes !== null && typeof input.notes !== 'string') return { ok: false, error: 'notes must be text' };
    update.notes = input.notes as string | null;
  }
  if (Object.keys(update).length === 0) return { ok: false, error: 'Nothing to update (send status and/or notes)' };
  return { ok: true, value: update };
}
