import { checkStatusChange, STATUS_OVERRIDE_FLAG, type StatusChangeError } from './status-change-validation';

/**
 * The approve / decline buttons on an event-request notification change the
 * event's status. They used to write it directly: no rule check (a request
 * with no date could be "approved" straight to scheduled, a decline saved no
 * reason), no statusChangedAt, soft-deleted events included, and Undo always
 * reset the event to 'new' whatever it was before.
 *
 * planNotificationStatusChange works out the update, or the reason it isn't
 * allowed, using the same validateStatusChange as every other path.
 */

export class StatusActionError extends Error {
  readonly statusCode: number;
  readonly details?: StatusChangeError;

  constructor(message: string, statusCode: number, details?: StatusChangeError) {
    super(message);
    this.name = 'StatusActionError';
    this.statusCode = statusCode;
    this.details = details;
  }
}

const TARGET_STATUS: Record<string, 'scheduled' | 'declined'> = {
  approve: 'scheduled',
  accept: 'scheduled',
  decline: 'declined',
  reject: 'declined',
};

export function isStatusAction(actionType: string): boolean {
  return actionType in TARGET_STATUS;
}

export interface StatusActionPlan {
  previousStatus: string | null;
  updates: Record<string, unknown>;
  /** Set when a broken rule was overridden ("Save anyway"); the caller records it. */
  overriddenWarning?: StatusChangeError;
}

export function planNotificationStatusChange(
  event: Record<string, unknown> & { status?: string | null; deletedAt?: unknown },
  actionType: string,
  actionData: Record<string, unknown> | undefined,
  now: Date,
): StatusActionPlan {
  const toStatus = TARGET_STATUS[actionType];
  if (!toStatus) {
    throw new StatusActionError(`Unknown action type: ${actionType}`, 400);
  }
  if (event.deletedAt) {
    throw new StatusActionError('This event request has been deleted.', 404);
  }

  const previousStatus = event.status ?? null;
  const updates: Record<string, unknown> = {};

  // A decline from the notification may carry a reason; keep any reason the
  // event already has.
  const reason = typeof actionData?.reason === 'string' ? actionData.reason.trim() : '';
  if (toStatus === 'declined' && reason && !event.declinedReason) {
    updates.declinedReason = reason;
  }

  const check = checkStatusChange({
    fromStatus: previousStatus,
    toStatus,
    updates,
    original: event,
    override: actionData?.[STATUS_OVERRIDE_FLAG] === true,
  });
  if (check.outcome === 'blocked') {
    throw new StatusActionError(check.response.message, 400, check.response);
  }

  updates.status = toStatus;
  updates.updatedAt = now;
  if (previousStatus !== toStatus) {
    updates.statusChangedAt = now;
  }
  return {
    previousStatus,
    updates,
    ...(check.outcome === 'overridden' ? { overriddenWarning: check.warning } : {}),
  };
}

/**
 * Undo puts the event back to the status it had before the action, which the
 * action stored in its history metadata. Older history rows have no
 * previousStatus; for them the old behaviour ('new') is kept.
 */
export function statusToRestoreOnUndo(metadata: unknown): string {
  const prev = (metadata as { result?: { previousStatus?: unknown } } | null)?.result?.previousStatus;
  return typeof prev === 'string' && prev.trim() !== '' ? prev : 'new';
}
