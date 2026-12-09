import {
  getReasonField,
  getReasonSatisfyingFields,
  getTransitionError,
  isValidTransition,
  requiresReason,
  type EventStatus,
} from '@shared/event-status-workflow';

/**
 * The rules every status change must pass, whichever path makes it.
 *
 * Extracted unchanged from PATCH /api/event-requests/:id so the other paths
 * that can write `status` (PUT /:id, the external intake API, the admin status
 * endpoint) apply the same checks instead of skipping them:
 *   1. The target is a status an event may move to. Transitions are allow-all
 *      by design (staff override), so in practice this rejects unknown values
 *      and the retired 'rescheduled'.
 *   2. declined / cancelled / non_event record a reason (any field from
 *      getReasonSatisfyingFields, from this request or already on the event).
 *   3. scheduled / rescheduled have an event date (scheduled or desired).
 *
 * `toStatus` must already be normalized (normalizeIncomingStatus).
 * Returns null when the change is allowed (or isn't a change).
 */
export interface StatusChangeError {
  message: string;
  error: 'INVALID_STATUS_TRANSITION' | 'MISSING_REASON' | 'MISSING_EVENT_DATE';
  currentStatus?: string | null;
  requestedStatus: string;
  reasonField?: string;
}

export function validateStatusChange(args: {
  fromStatus: string | null | undefined;
  toStatus: string;
  /** Fields sent in this request (after the route's own normalization). */
  updates: Record<string, unknown>;
  /** The stored event before this request. */
  original: Record<string, unknown>;
}): StatusChangeError | null {
  const { fromStatus, toStatus, updates, original } = args;
  if (!toStatus || toStatus === fromStatus) return null;

  const from = fromStatus as EventStatus;
  const to = toStatus as EventStatus;

  if (!isValidTransition(from, to)) {
    return {
      message: getTransitionError(from, to),
      error: 'INVALID_STATUS_TRANSITION',
      currentStatus: fromStatus,
      requestedStatus: toStatus,
    };
  }

  // Incoming value wins when the request sends the field (even null/''),
  // otherwise what's already on the record.
  const effective = (field: string) => (updates[field] !== undefined ? updates[field] : original[field]);

  if (requiresReason(to)) {
    const satisfied = getReasonSatisfyingFields(to).some((field) => {
      const value = effective(field);
      return typeof value === 'string' && value.trim() !== '';
    });
    if (!satisfied) {
      return {
        message: `A reason or note is required to mark this event as "${toStatus}".`,
        error: 'MISSING_REASON',
        requestedStatus: toStatus,
        reasonField: getReasonField(to),
      };
    }
  }

  // An event can't land on the calendar without a date. `??` after resolving
  // each field keeps an explicit null clear in this request from falling back.
  if (to === 'scheduled' || to === 'rescheduled') {
    const dateForCalendar = effective('scheduledEventDate') ?? effective('desiredEventDate');
    if (!dateForCalendar) {
      return {
        message: `An event date is required to mark this event as "${toStatus}". Please add an event date first.`,
        error: 'MISSING_EVENT_DATE',
        requestedStatus: toStatus,
      };
    }
  }

  return null;
}
