import { sql, type SQL } from 'drizzle-orm';
import { eventRequests } from '@shared/schema';
import { normalizeGroupName } from './planning-sheet-row-update';

/**
 * Group names on the planning sheet.
 *
 * An event has an organization name and an optional department. On the sheet
 * they share the one Group Name cell, written as the organization then the
 * department with a plain space and no dash ("Emory University Biology Dept").
 * Matching a sheet row to an event tries the organization name alone first
 * (as before), then the organization and department together, ignoring
 * punctuation so "Emory University - Biology Dept" or "... (Biology Dept)"
 * typed by hand still match.
 */

/** Lowercase, "&" as "and", punctuation and runs of spaces as one space. */
export function looseGroupName(name: string | null | undefined): string {
  return String(name ?? '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/** What the app writes in the sheet's Group Name cell for an event. */
export function planningSheetGroupName(
  organizationName: string | null | undefined,
  department: string | null | undefined
): string {
  const org = String(organizationName ?? '').trim().replace(/\s+/g, ' ');
  const dept = String(department ?? '').trim().replace(/\s+/g, ' ');
  if (!dept) return org;
  if (!org) return dept;
  // Don't repeat a department the organization name already ends with.
  const looseOrg = looseGroupName(org);
  const looseDept = looseGroupName(dept);
  if (looseOrg === looseDept || looseOrg.endsWith(` ${looseDept}`)) return org;
  return `${org} ${dept}`;
}

/** Does this sheet Group Name refer to this event's group? */
export function sheetGroupNameMatchesEvent(
  sheetGroupName: string | null | undefined,
  event: { organizationName?: string | null; department?: string | null }
): boolean {
  const sheet = normalizeGroupName(sheetGroupName);
  if (!sheet) return false;
  if (sheet === normalizeGroupName(event.organizationName)) return true;
  if (!String(event.department ?? '').trim()) return false;
  const loose = looseGroupName(sheetGroupName);
  return (
    !!loose &&
    loose === looseGroupName(`${event.organizationName ?? ''} ${event.department ?? ''}`)
  );
}

/**
 * SQL version of sheetGroupNameMatchesEvent for event_requests queries: the
 * organization name alone (trimmed, case and repeated spaces ignored), or the
 * organization and department together with punctuation ignored.
 */
export function sheetGroupNameMatchesEventSql(sheetGroupName: string): SQL {
  const plain = normalizeGroupName(sheetGroupName);
  const loose = looseGroupName(sheetGroupName);
  return sql`(
    LOWER(REGEXP_REPLACE(TRIM(${eventRequests.organizationName}), '\\s+', ' ', 'g')) = ${plain}
    OR (
      ${loose} <> ''
      AND NULLIF(TRIM(${eventRequests.department}), '') IS NOT NULL
      AND BTRIM(REGEXP_REPLACE(
        REPLACE(LOWER(COALESCE(${eventRequests.organizationName}, '') || ' ' || ${eventRequests.department}), '&', ' and '),
        '[^a-z0-9]+', ' ', 'g'
      )) = ${loose}
    )
  )`;
}
