import {
  getReasonField,
  getReasonSatisfyingFields,
  getTransitionError,
  isValidTransition,
  requiresReason,
  type EventStatus,
} from '@shared/event-status-workflow';
import { STATUS_OVERRIDE_FLAG } from '@shared/status-override';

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

/**
 * First contact (toolkit sent, follow-up email or call logged) moves a NEW
 * request into in_process. It must not move anything else: those routes used
 * to set in_process unconditionally, so logging a call on a scheduled event, or
 * marking the toolkit sent from a standby or cancelled card, quietly moved the
 * event back to in_process.
 * Returns 'in_process' when the status should change, otherwise null.
 */
export function statusAfterFirstContact(currentStatus: string | null | undefined): 'in_process' | null {
  return currentStatus === 'new' ? 'in_process' : null;
}

/**
 * Status rules are warnings staff can override, not hard blocks (the team's
 * decision: they need to be able to correct or force a record). A request that
 * breaks a rule gets back the rule's error with `canOverride: true`; the
 * client asks "Save anyway?" and resends with this flag, and the change is
 * saved and recorded in audit_logs as an override.
 *
 * Only an unknown or retired status value can't be overridden: that isn't a
 * judgement call, and the database CHECK on status would refuse it anyway.
 */
export { STATUS_OVERRIDE_FLAG };

export function isOverridableStatusError(error: StatusChangeError): boolean {
  return error.error === 'MISSING_REASON' || error.error === 'MISSING_EVENT_DATE';
}

/**
 * Removes the override flag from a request body (so it's never treated as an
 * event field) and returns whether it was set to true.
 */
export function takeStatusOverride(body: Record<string, unknown> | null | undefined): boolean {
  if (!body || typeof body !== 'object') return false;
  const value = body[STATUS_OVERRIDE_FLAG];
  delete body[STATUS_OVERRIDE_FLAG];
  return value === true;
}

export type StatusRuleOutcome =
  | { outcome: 'ok' }
  | { outcome: 'overridden'; warning: StatusChangeError }
  | { outcome: 'blocked'; response: StatusChangeError & { canOverride: boolean; overrideFlag?: string } };

/**
 * validateStatusChange plus the override decision. Routes respond 400 with
 * `response` when blocked, and call recordStatusOverride when overridden.
 */
export function checkStatusChange(
  args: Parameters<typeof validateStatusChange>[0] & { override: boolean },
): StatusRuleOutcome {
  const { override, ...rest } = args;
  const error = validateStatusChange(rest);
  if (!error) return { outcome: 'ok' };
  const canOverride = isOverridableStatusError(error);
  if (canOverride && override) return { outcome: 'overridden', warning: error };
  return {
    outcome: 'blocked',
    response: canOverride ? { ...error, canOverride: true, overrideFlag: STATUS_OVERRIDE_FLAG } : { ...error, canOverride: false },
  };
}
