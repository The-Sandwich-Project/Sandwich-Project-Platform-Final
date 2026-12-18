/**
 * How the Event Requests sheet sync tells whether a sheet row is a request it
 * has already imported, without any ID column on the sheet.
 *
 * A row's number is not an identity: rows get inserted, sorted and deleted, and
 * production has 183 row numbers that each belong to several events. What does
 * identify one form submission is who sent it and when:
 *   same organization + same email + submitted within SAME_SUBMISSION_WINDOW_MS.
 * Checked against production (2026-12-16): every pair of sync-created events
 * that fits this rule is one submission imported twice (once under the old id
 * format, again under the new one, often after its date was edited on the sheet).
 *
 * The window is hours, not seconds, because the same submission has been stored
 * with different times when the timestamp parsing changed (Eastern vs UTC, so
 * 4 to 5 hours apart).
 *
 * A group can also send two real requests within a few hours (e.g. for two
 * dates), so a time match alone is not enough. Two more checks keep those apart:
 *   - the messages must agree (every duplicate pair on production has the same
 *     message), and
 *   - the sync skips any stored event that another row still on the sheet
 *     already owns by id (see the claimed-id check in the sync).
 */

export const SAME_SUBMISSION_WINDOW_MS = 6 * 60 * 60 * 1000;

/** An event already in the database (only the fields the matching reads). */
export interface StoredRequestIdentity {
  organizationName: string | null;
  email: string | null;
  createdAt: Date | string | null;
  externalId: string | null;
  message?: string | null;
}

/** A sheet row being synced. */
export interface IncomingRequestIdentity {
  organizationName: string | null | undefined;
  email: string | null | undefined;
  /** The row's "Submitted on" time, or null when the cell is blank or unreadable. */
  submittedAt: Date | null;
  /** Every id this row could have been stored under (sheet id, old and new hash). */
  externalIds: string[];
  /** The row's message. When both sides have one, they must agree. */
  message?: string | null;
}

export function normalizeIdentityText(value: string | null | undefined): string {
  return (value ?? '').trim().toLowerCase();
}

/** Message text compared loosely: case and runs of whitespace don't matter. */
function normalizeMessage(value: string | null | undefined): string {
  return (value ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
}

function toTime(value: Date | string | null | undefined): number | null {
  if (value === null || value === undefined || value === '') return null;
  const time = value instanceof Date ? value.getTime() : new Date(value).getTime();
  return Number.isNaN(time) ? null : time;
}

/** True when both times are known and within the same-submission window. */
export function submittedAtSameTime(
  storedCreatedAt: Date | string | null,
  submittedAt: Date | null
): boolean | null {
  const stored = toTime(storedCreatedAt);
  const incoming = toTime(submittedAt);
  if (stored === null || incoming === null) return null;
  return Math.abs(stored - incoming) <= SAME_SUBMISSION_WINDOW_MS;
}

/**
 * Same form submission: organization and email both present and equal,
 * submitted within the window, and (when both have one) the same message.
 * Missing organization, email or time never count as a match.
 */
export function isSameSubmission(
  stored: StoredRequestIdentity,
  incoming: IncomingRequestIdentity
): boolean {
  const storedOrg = normalizeIdentityText(stored.organizationName);
  const storedEmail = normalizeIdentityText(stored.email);
  if (!storedOrg || !storedEmail) return false;
  if (storedOrg !== normalizeIdentityText(incoming.organizationName)) return false;
  if (storedEmail !== normalizeIdentityText(incoming.email)) return false;
  const storedMessage = normalizeMessage(stored.message);
  const incomingMessage = normalizeMessage(incoming.message);
  if (storedMessage && incomingMessage && storedMessage !== incomingMessage) return false;
  return submittedAtSameTime(stored.createdAt, incoming.submittedAt) === true;
}

/**
 * An event stored with the same sheet row number as this row: is it this row's
 * request, or an older request that used to sit at that row number?
 *
 * - Different organizations: different requests (the guard that was already here).
 * - Stored under one of this row's ids: same request.
 * - Both submission times known: same request only if they agree. This is the
 *   new part: without it, a returning group's second request landing on a row
 *   number its first request once had was skipped as "already imported".
 * - Otherwise there's nothing else to go on, so keep the old answer (same request).
 */
export function rowNumberMatchIsSameRequest(
  stored: StoredRequestIdentity,
  incoming: IncomingRequestIdentity
): boolean {
  const storedOrg = normalizeIdentityText(stored.organizationName);
  const incomingOrg = normalizeIdentityText(incoming.organizationName);
  if (storedOrg && incomingOrg && storedOrg !== incomingOrg) return false;
  if (stored.externalId && incoming.externalIds.includes(stored.externalId.trim())) return true;
  const sameTime = submittedAtSameTime(stored.createdAt, incoming.submittedAt);
  return sameTime ?? true;
}
