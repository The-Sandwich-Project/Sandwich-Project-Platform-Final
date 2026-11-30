/**
 * Proposed current status for an event request whose stored status is
 * retired, blank or unrecognized. Used by scripts/reconcile-event-statuses.ts
 * to build a review file; nothing is changed until a person approves each
 * entry.
 *
 * A proposal is only made where the app already has a rule for that value.
 * Anything else comes back with toStatus: null and must be decided by hand:
 * this function never guesses.
 */
import {
  EVENT_STATUSES,
  RETIRED_STATUSES,
  getReasonSatisfyingFields,
  getScheduledDateDefault,
  requiresReason,
  type EventStatus,
} from '@shared/event-status-workflow';
import { normalizeSheetStatus } from './sheet-status';
import { statusTransitionEffects } from './status-transition-effects';

export interface LegacyStatusRow {
  id: number;
  status: string | null;
  scheduledEventDate: Date | string | null;
  desiredEventDate: Date | string | null;
  message?: string | null;
}

export interface StatusMappingProposal {
  /** Proposed current status, or null when no app rule applies. */
  toStatus: EventStatus | null;
  /** Which existing app rule the proposal comes from (or why there is none). */
  rule: string;
  /** Things the reviewer should check before approving. */
  notes: string[];
}

/** Statuses an approved mapping may move a row TO. */
export const ASSIGNABLE_STATUSES: readonly EventStatus[] =
  EVENT_STATUSES.filter((s) => !RETIRED_STATUSES.includes(s));

const EXCEL_IMPORT_MESSAGE = 'Imported from Excel file';

function dateHasPassed(d: Date | string | null, now: Date): boolean {
  if (!d) return false;
  const t = new Date(d).getTime();
  return !Number.isNaN(t) && t < now.getTime();
}

/** True when a stored status should be reported for review. */
export function statusNeedsMapping(status: string | null | undefined): boolean {
  if (typeof status !== 'string') return true;
  if (!(EVENT_STATUSES as readonly string[]).includes(status)) return true;
  return RETIRED_STATUSES.includes(status as EventStatus);
}

export function proposeStatusMapping(
  row: LegacyStatusRow,
  now: Date = new Date()
): StatusMappingProposal {
  const raw = row.status;
  const trimmed = (raw ?? '').trim();
  const notes: string[] = [];

  if (!trimmed) {
    return {
      toStatus: null,
      rule: 'Blank status: no app rule says what it should be. Pick a status by hand.',
      notes,
    };
  }

  // Case/spacing variants and known aliases ("Scheduled ", "In Progress",
  // "Canceled") resolve the same way the intake-sheet import does.
  const normalized = normalizeSheetStatus(trimmed);
  const key = trimmed.toLowerCase();

  // Retired "rescheduled": same rule as scripts/retire-rescheduled-status.ts
  // and shared/event-status-workflow.ts RETIRED_STATUSES.
  if (normalized === 'rescheduled') {
    if (row.scheduledEventDate) {
      return {
        toStatus: 'scheduled',
        rule: 'Retired "rescheduled" with a scheduled date becomes Scheduled (RETIRED_STATUSES; retire-rescheduled-status.ts).',
        notes,
      };
    }
    return {
      toStatus: 'in_process',
      rule: 'Retired "rescheduled" without a scheduled date goes back to In Process with "Needs new date" (RETIRED_STATUSES; retire-rescheduled-status.ts).',
      notes,
    };
  }

  if (normalized) {
    return {
      toStatus: normalized,
      rule: `"${raw}" is a different spelling/case of "${normalized}" (server/utils/sheet-status.ts).`,
      notes,
    };
  }

  // "Postponed" was removed and merged into Standby (CLAUDE.md, Common Gotchas).
  if (key === 'postponed') {
    notes.push(
      'Standby gets a check-back reminder date a week out (statusTransitionEffects).'
    );
    if (dateHasPassed(row.scheduledEventDate ?? row.desiredEventDate, now)) {
      notes.push(
        'The event date has passed: check whether it should be Declined, Cancelled or Completed instead.'
      );
    }
    return {
      toStatus: 'standby',
      rule: 'Removed status "postponed" was merged into Standby.',
      notes,
    };
  }

  // 'contact_completed' was written by PATCH /api/event-requests/:id/details
  // after a first contact got a response, which is In Process by definition
  // (STATUS_DEFINITIONS.in_process: toolkit received and at least one contact
  // made). The Excel import also wrote it, for rows it described as scheduled
  // events, and some reports read it as "completed": those are left to a
  // person.
  if (key === 'contact_completed') {
    if ((row.message ?? '').startsWith(EXCEL_IMPORT_MESSAGE)) {
      return {
        toStatus: null,
        rule: 'Written by the Excel import, which described these rows as scheduled events; no single rule applies. Pick Scheduled, Completed or In Process by hand.',
        notes,
      };
    }
    if (dateHasPassed(row.scheduledEventDate ?? row.desiredEventDate, now)) {
      notes.push(
        'The event date has passed: check whether it happened (Completed) before approving In Process.'
      );
    }
    return {
      toStatus: 'in_process',
      rule: '"contact_completed" meant a first contact got a response, which is In Process by definition (STATUS_DEFINITIONS.in_process).',
      notes,
    };
  }

  return {
    toStatus: null,
    rule: `No app rule maps "${raw}". Pick a status by hand.`,
    notes,
  };
}

/** The stored fields a reviewed status move reads (camelCase, as in the schema). */
export interface ReviewedMoveRow {
  status: string | null;
  scheduledEventDate: Date | string | null;
  desiredEventDate: Date | string | null;
  isConfirmed: boolean | null;
  showOnVolunteerHub: boolean | null;
  declinedReason?: string | null;
  declinedNotes?: string | null;
  cancelledReason?: string | null;
  cancelledNotes?: string | null;
  nonEventReason?: string | null;
  nonEventNotes?: string | null;
  planningNotes?: string | null;
  schedulingNotes?: string | null;
}

export type ReviewedMovePlan =
  | { ok: true; fields: Record<string, unknown> }
  | { ok: false; reason: string };

/**
 * What an approved move to `toStatus` must check and set, mirroring the
 * PATCH /api/event-requests/:id status handling so a bulk correction can't
 * do what the app would refuse, or skip what it would do:
 *  - blocked: Declined/Cancelled/Non-Event with no reason or note; Scheduled
 *    with no event date (scheduled or desired);
 *  - Scheduled: copy the desired date into an empty scheduled date
 *    (getScheduledDateDefault), confirm the date and show it on the Volunteer
 *    Hub. Not for a retired "rescheduled" event, which was already on the
 *    calendar: its confirmed/Hub flags are left as people set them;
 *  - Completed: confirm; Declined/Cancelled/Non-Event: stamp *_at;
 *  - plus statusTransitionEffects (standby stamp + check-back date, "needs new
 *    date" marker), keyed on the canonical source status.
 * `fields` holds only what changes besides status/statusChangedAt.
 */
export function planReviewedStatusMove(
  row: ReviewedMoveRow,
  toStatus: EventStatus,
  now: Date
): ReviewedMovePlan {
  if (requiresReason(toStatus)) {
    const has = getReasonSatisfyingFields(toStatus).some((f) => {
      const v = (row as unknown as Record<string, unknown>)[f];
      return typeof v === 'string' && v.trim() !== '';
    });
    if (!has) {
      return {
        ok: false,
        reason: `"${toStatus}" needs a reason or note (${getReasonSatisfyingFields(toStatus).join(', ')}); add one in the app first`,
      };
    }
  }

  if (
    toStatus === 'scheduled' &&
    !row.scheduledEventDate &&
    !row.desiredEventDate
  ) {
    return {
      ok: false,
      reason: '"scheduled" needs an event date; add one in the app first',
    };
  }

  const fromCanonical = normalizeSheetStatus(row.status) ?? row.status;
  const fields: Record<string, unknown> = {
    ...statusTransitionEffects({
      fromStatus: fromCanonical,
      toStatus,
      updates: {},
      now,
    }),
  };

  if (toStatus === 'scheduled') {
    const dateDefault = getScheduledDateDefault(
      toStatus,
      row.scheduledEventDate,
      row.desiredEventDate
    );
    if (dateDefault !== undefined) fields.scheduledEventDate = dateDefault;
    if (fromCanonical !== 'rescheduled') {
      if (!row.isConfirmed) fields.isConfirmed = true;
      if (!row.showOnVolunteerHub) fields.showOnVolunteerHub = true;
    }
  }
  if (toStatus === 'completed' && !row.isConfirmed) fields.isConfirmed = true;
  if (toStatus === 'declined') fields.declinedAt = now;
  if (toStatus === 'cancelled') fields.cancelledAt = now;
  if (toStatus === 'non_event') fields.nonEventAt = now;

  return { ok: true, fields };
}
