/**
 * Validation-audit PROOF tests for docs/validation-audit/event-forms.md.
 *
 * Findings still open (EF-01, EF-09 to EF-11, EF-13 date rules, EF-08 status
 * 'completed' on create) document a CURRENTLY-ACCEPTED input and PASS while the
 * gap exists. Findings fixed since the audit (EF-02 to EF-08, EF-12, EF-14)
 * were flipped: they now assert the invalid input is REJECTED, so they fail if
 * the fix is undone. They target the SHARED schemas and the shared status-workflow —
 * the layers that are unit-testable without a DB or a running server. Findings
 * that live only inside a route handler (req.body mass-assignment, PUT skipping
 * isValidTransition, the external API, completion routes) cannot be exercised
 * here without booting Express + Postgres and are marked UNVERIFIED in the
 * report; the schema-level tests below still prove that NOTHING in the shared
 * layer would stop those payloads.
 *
 * Run: npx jest --config docs/validation-audit/tests/jest.config.cjs
 */
import {
  insertEventRequestSchema,
  importFromSheetsSchema,
  insertEventVolunteerSchema,
  eventRequestCrossFieldIssues,
} from '@shared/schema';
import {
  isValidTransition,
  requiresReason,
  getReasonSatisfyingFields,
  EVENT_STATUSES,
  RETIRED_STATUSES,
  VALID_STATUS_TRANSITIONS,
} from '@shared/event-status-workflow';

const base = (over: Record<string, unknown> = {}) => ({ externalId: `t-${Math.random()}`, ...over });

// ─────────────────────────────────────────────────────────────────────────
// EF-01 — Email format only enforced by insertEventRequestSchema; the Google
// Sheet import schema accepts any string as an email.
// ─────────────────────────────────────────────────────────────────────────
describe('EF-01 import schema accepts invalid email', () => {
  it('importFromSheetsSchema accepts "not-an-email" for Email Address', () => {
    const r = importFromSheetsSchema.safeParse({
      date: '2025-01-01',
      'Group Name': 'Test Org',
      'Email Address': 'not-an-email',
    });
    expect(r.success).toBe(true);
  });
});

// ─────────────────────────────────────────────────────────────────────────
// EF-02 — estimatedSandwichCount accepts negative and non-integer numbers.
// ─────────────────────────────────────────────────────────────────────────
// FIXED: now a whole number, 0 or more.
describe('EF-02 estimated sandwich count has no range / integer rule (fixed)', () => {
  it('rejects a negative count', () => {
    const r = insertEventRequestSchema.safeParse(base({ estimatedSandwichCount: -500 }));
    expect(r.success).toBe(false);
  });
  it('rejects a non-integer count', () => {
    const r = insertEventRequestSchema.safeParse(base({ estimatedSandwichCount: 12.7 }));
    expect(r.success).toBe(false);
  });
});

// ─────────────────────────────────────────────────────────────────────────
// EF-03 — No min<=max cross-field rule between estimate min/max.
// ─────────────────────────────────────────────────────────────────────────
// FIXED: checked by eventRequestCrossFieldIssues (routes call it after parsing;
// a whole-object refine on the schema would break .partial()).
describe('EF-03 estimate range min>max (fixed)', () => {
  it('flags min greater than max', () => {
    const issues = eventRequestCrossFieldIssues({ estimatedSandwichCountMin: 900, estimatedSandwichCountMax: 100 });
    expect(issues.map((i) => i.path)).toContain('estimatedSandwichCountMax');
  });
  it('allows min equal to max', () => {
    expect(eventRequestCrossFieldIssues({ estimatedSandwichCountMin: 100, estimatedSandwichCountMax: 100 })).toEqual([]);
  });
});

// ─────────────────────────────────────────────────────────────────────────
// EF-04 — Attendance breakdown (adults+teens+kids) not reconciled against
// actualAttendance, and each accepts negatives / non-integers.
// ─────────────────────────────────────────────────────────────────────────
// FIXED: breakdown checked by eventRequestCrossFieldIssues; each number 0+.
describe('EF-04 attendance numbers (fixed)', () => {
  it('flags adults+kids exceeding total actualAttendance', () => {
    const issues = eventRequestCrossFieldIssues({ actualAttendance: 10, attendanceAdults: 900, attendanceKids: 900 });
    expect(issues.map((i) => i.path)).toContain('actualAttendance');
  });
  it('rejects negative attendance', () => {
    const r = insertEventRequestSchema.safeParse(base({ attendanceAdults: -5 }));
    expect(r.success).toBe(false);
  });
});

// ─────────────────────────────────────────────────────────────────────────
// EF-05 — Times are free-form strings; "99:99 banana" is accepted, no HH:mm.
// ─────────────────────────────────────────────────────────────────────────
// FIXED: times must read as a time of day.
describe('EF-05 event times (fixed)', () => {
  it('rejects a nonsense start/end time', () => {
    const r = insertEventRequestSchema.safeParse(
      base({ eventStartTime: '99:99 banana', eventEndTime: 'whenever' })
    );
    expect(r.success).toBe(false);
  });
});

// ─────────────────────────────────────────────────────────────────────────
// EF-06 — latitude / longitude are plain strings; any text is accepted.
// ─────────────────────────────────────────────────────────────────────────
// FIXED
describe('EF-06 lat/long (fixed)', () => {
  it('rejects non-numeric lat/long', () => {
    const r = insertEventRequestSchema.safeParse(base({ latitude: 'north', longitude: 'left' }));
    expect(r.success).toBe(false);
  });
});

// ─────────────────────────────────────────────────────────────────────────
// EF-07 — socialMediaPostLink is a plain text column; not a URL.
// ─────────────────────────────────────────────────────────────────────────
// FIXED
describe('EF-07 social media link (fixed)', () => {
  it('rejects a non-URL string', () => {
    const r = insertEventRequestSchema.safeParse(base({ socialMediaPostLink: 'not a url' }));
    expect(r.success).toBe(false);
  });
});

// ─────────────────────────────────────────────────────────────────────────
// EF-08 — status on create is a free string; no enum, so a bogus status and a
// direct "completed" on a brand-new record both validate.
// ─────────────────────────────────────────────────────────────────────────
// PARTLY FIXED: unknown values are rejected. Creating straight into a real
// status (e.g. completed) stays allowed on purpose: staff can override.
describe('EF-08 status on create', () => {
  it('rejects an unknown status value (fixed)', () => {
    const r = insertEventRequestSchema.safeParse(base({ status: 'party_time' }));
    expect(r.success).toBe(false);
  });
  it('still accepts status=completed on creation with no event/date (by design)', () => {
    const r = insertEventRequestSchema.safeParse(base({ status: 'completed' }));
    expect(r.success).toBe(true);
  });
});

// ─────────────────────────────────────────────────────────────────────────
// EF-09 — Transition restrictions are DISABLED: every status -> every status
// is "valid", so new -> completed passes isValidTransition. (By design: staff
// must be able to override.) Since the audit, the retired 'rescheduled' status
// can no longer be chosen as a target; everything else is still allowed.
// ─────────────────────────────────────────────────────────────────────────
describe('EF-09 status transitions are allow-all', () => {
  it('isValidTransition(new, completed) is true (restrictions disabled)', () => {
    expect(isValidTransition('new', 'completed')).toBe(true);
  });
  it('every status can reach every other non-retired status', () => {
    for (const from of EVENT_STATUSES) {
      for (const to of EVENT_STATUSES) {
        if (from === to) continue;
        if (RETIRED_STATUSES.includes(to)) {
          expect(VALID_STATUS_TRANSITIONS[from]).not.toContain(to);
        } else {
          expect(VALID_STATUS_TRANSITIONS[from]).toContain(to);
        }
      }
    }
  });
});

// ─────────────────────────────────────────────────────────────────────────
// EF-10 — The reason requirement is satisfied by generic planningNotes /
// schedulingNotes, so a decline/cancel/non_event "reason" can be any unrelated
// note text — the structured reason column is never actually required.
// ─────────────────────────────────────────────────────────────────────────
describe('EF-10 reason requirement satisfiable by generic notes', () => {
  it('declined/cancelled/non_event all accept planningNotes as the reason', () => {
    for (const s of ['declined', 'cancelled', 'non_event'] as const) {
      expect(requiresReason(s)).toBe(true);
      expect(getReasonSatisfyingFields(s)).toContain('planningNotes');
    }
  });
});

// ─────────────────────────────────────────────────────────────────────────
// EF-11 — standby / stalled require NO reason or date even though they have
// reason/date columns (standbyReason, standbyExpectedDate, stalledReason...).
// ─────────────────────────────────────────────────────────────────────────
describe('EF-11 standby/stalled require no reason', () => {
  it('requiresReason is false for standby and stalled', () => {
    expect(requiresReason('standby')).toBe(false);
    expect(requiresReason('stalled')).toBe(false);
  });
});

// ─────────────────────────────────────────────────────────────────────────
// EF-12 — Volunteer role is a free string in the shared schema (the enum check
// lives only in the hub route, NOT in the legacy POST /:eventId/volunteers
// path that reuses this schema).
// ─────────────────────────────────────────────────────────────────────────
// FIXED
describe('EF-12 event volunteer role/status/email (fixed)', () => {
  it('rejects an arbitrary role and status', () => {
    const r = insertEventVolunteerSchema.safeParse({
      eventRequestId: 1,
      role: 'supreme-overlord',
      status: 'whatever',
    });
    expect(r.success).toBe(false);
  });
  it('rejects a malformed volunteer email', () => {
    const r = insertEventVolunteerSchema.safeParse({
      eventRequestId: 1,
      role: 'general',
      volunteerEmail: 'nope',
    });
    expect(r.success).toBe(false);
  });
});

// ─────────────────────────────────────────────────────────────────────────
// EF-13 — No end-before-start / past-date rule anywhere in the shared schema.
// A desired date in the past and an end time before the start time both pass.
// ─────────────────────────────────────────────────────────────────────────
describe('EF-13 no date/time ordering rules', () => {
  it('accepts a desiredEventDate far in the past', () => {
    const r = insertEventRequestSchema.safeParse(base({ desiredEventDate: '1990-01-01' }));
    expect(r.success).toBe(true);
  });
  it('end before start passes the schema but is flagged by the cross-field check (fixed)', () => {
    const r = insertEventRequestSchema.safeParse(
      base({ eventStartTime: '17:00', eventEndTime: '09:00' })
    );
    expect(r.success).toBe(true);
    const issues = eventRequestCrossFieldIssues({ eventStartTime: '17:00', eventEndTime: '09:00' });
    expect(issues.map((i) => i.path)).toContain('eventEndTime');
  });
});

// ─────────────────────────────────────────────────────────────────────────
// EF-14 — driversNeeded / speakersNeeded / volunteersNeeded accept negatives.
// ─────────────────────────────────────────────────────────────────────────
// FIXED
describe('EF-14 "needed" counts (fixed)', () => {
  it('rejects negative driversNeeded', () => {
    const r = insertEventRequestSchema.safeParse(base({ driversNeeded: -3 }));
    expect(r.success).toBe(false);
  });
});
