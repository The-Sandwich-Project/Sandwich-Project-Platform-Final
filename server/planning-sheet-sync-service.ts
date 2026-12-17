import { google } from 'googleapis';
import { randomUUID } from 'crypto';
import { totalFromFields } from '@shared/sandwich-estimate';
import { parsePlanningStaffing, indexPeople } from './services/planning-sheet-row-update';
import { loadAssigneesByIds } from './services/assignee-directory';
import { extractNameFromAssignmentId } from '@shared/assignment-ids';
import { JWT } from 'google-auth-library';
import { db } from './db';
import { eq, desc, inArray, and, gte, sql, isNull, ne } from 'drizzle-orm';
import { eventRequests, proposedSheetChanges, users } from '@shared/schema';
import { logger } from './utils/production-safe-logger';
import { getEffectiveEventDate } from '../shared/event-validation-utils';
import {
  APP_WRITTEN_COLUMNS,
  appCellWrites,
  newSheetRow,
  resolvePlanningHeaders,
  proposalTabMismatch,
  currentPlanningTabName,
  planningTabNameVariants,
  normalizeSyncId,
  SYNC_ID_LOGICAL_COLUMN,
  toLogicalRow,
  type PlanningHeaderMap,
} from './services/planning-sheet-headers';
import { pickPlanningRowForEvent, syncIdAction } from './services/planning-sheet-sync-match';
import { planningSheetGroupName, sheetGroupNameMatchesEvent } from './services/planning-sheet-group-name';
import { storePlanningSheetSyncId } from './services/planning-sheet-sync-id-store';
import {
  attendeeLine,
  formatNextDayCell,
  formatPickupCell,
  formatSheetTime,
  formatVanNeededForSheet,
  formatVanTimeCell,
  joinContacts,
  mergeAttendeeLine,
} from './services/planning-sheet-values';
import { effectiveVanTime, usesTspVan, vanIsPending } from '@shared/van-rules';

/**
 * Planning Sheet logical columns.
 *
 * These are the app's own column numbers (proposals, merge choices and the
 * push preview use them). They are NOT the sheet's positions: every read and
 * write finds each column by its header in row 1
 * (services/planning-sheet-headers.ts), so the sheet can rename, move or
 * insert columns. New columns are added at the end; existing numbers never
 * change, because queued proposals store rows in this order.
 */
export const PLANNING_SHEET_COLUMNS = {
  DATE: 0,                    // A - Date
  DAY_OF_WEEK: 1,             // B - Day of Week
  GROUP_NAME: 2,              // C - Group Name
  EVENT_START_TIME: 3,        // D - Event Start time
  EVENT_END_TIME: 4,          // E - Event end time
  PICK_UP_TIME: 5,            // F - Pick up time
  PICK_UP_NEXT_DAY: 6,        // G - Pick up next day?
  ALL_DETAILS: 7,             // H - ALL DETAILS
  VAN_BOOKED: 8,              // I - Van Needed (AM/PM/mid-day/All day?): the van time of day
  VAN_NEEDED_FOR: 9,          // J - Van needed for? (Transport / Refrigeration)
  STAFFING: 10,               // K - Staffing (special format: D: Name, S: Name, V: Name)
  ESTIMATE_SANDWICHES: 11,    // L - Estimate # sandwiches
  DELI_OR_PBJ: 12,            // M - Deli or PBJ?
  FINAL_SANDWICHES: 13,       // N - Final # sandwiches made
  TOTAL_IN_APP: 14,           // O - #'s added to app (sheet-owned)
  FOLLOW_UP_EMAIL_SENT: 15,   // P - Follow-up email sent (sheet-owned; was "Social Post")
  SENT_TOOLKIT: 16,           // "Toolkit Sent" (sheet-owned now; the column is becoming TSP shopping)
  CONTACT_NAME: 17,           // R - Contact Name
  EMAIL: 18,                  // S - Email Address
  PHONE: 19,                  // T - Contact Cell Number
  TSP_CONTACT: 20,            // U - TSP Contact
  ADDRESS: 21,                // V - Address
  RECIPIENT_HOST: 22,         // W - Planned Recipient/Host Home
  AFTER_EVENT_NOTES: 23,      // X - After Event Notes
  CANCELLED: 24,              // Y - Cancelled
  NOTES: 25,                  // Z - "blank column" (sheet-owned)
  SYNC_ID: 26,                // sync_id: a per-row ID kept on the sheet (sheet-owned)
  UNLABELED_AB: 27,           // AB - Planning/Contact Notes (sheet-owned)
  TSP_SHOPPING: 28,           // TSP shopping: "Yes" when TSP buys the food, else blank
} as const;

/**
 * Columns the sheet owns. The app never writes them: new rows get blanks and
 * an existing row keeps whatever the sheet has, whatever merge decision was
 * picked ("use app" included). Matches the live sheet as of Nov 2026:
 * O "#'s added to app", P "Follow-up email sent", AA "sync_id", AB unlabeled.
 */
export const SHEET_OWNED_COLUMNS: readonly number[] = Object.values(PLANNING_SHEET_COLUMNS).filter(
  (i) => !APP_WRITTEN_COLUMNS.has(i),
);

/** A copy of a new row with every sheet-owned cell blank (for rows the app creates). */
export function blankSheetOwnedColumns(row: string[]): string[] {
  const out = [...row];
  for (const i of SHEET_OWNED_COLUMNS) if (i < out.length) out[i] = '';
  return out;
}

/** Copy the sheet's own values into the sheet-owned columns of a row about to be written. */
export function keepSheetOwnedColumns(row: string[], existingRaw: string[]): string[] {
  const out = [...row];
  for (const i of SHEET_OWNED_COLUMNS) out[i] = existingRaw[i] ?? '';
  return out;
}

/** Convert a 0-based column index to a spreadsheet letter (0 → A, 26 → AA, 27 → AB). */
export function planningSheetColumnLetter(index: number): string {
  let n = index;
  let s = '';
  do {
    s = String.fromCharCode(65 + (n % 26)) + s;
    n = Math.floor(n / 26) - 1;
  } while (n >= 0);
  return s;
}

export const PLANNING_SHEET_COLUMN_COUNT =
  Math.max(...Object.values(PLANNING_SHEET_COLUMNS)) + 1;

export const PLANNING_SHEET_LAST_COLUMN = planningSheetColumnLetter(
  PLANNING_SHEET_COLUMN_COUNT - 1
);

/**
 * How far right a read goes. The sheet's columns are found by header, and
 * sync_id sits far to the right (column BC), so read well past it.
 */
export const SHEET_READ_LAST_COLUMN = 'CZ';

/** The app-owned logical columns this sheet's header row has. */
export function writableColumnsOf(map: PlanningHeaderMap): number[] {
  return Array.from(map.columns.keys()).filter((l) => APP_WRITTEN_COLUMNS.has(l)).sort((a, b) => a - b);
}

/** Pre-J layout was A:AA (27 cells). Inserting J made A:AB (28 cells). */
export const LEGACY_PLANNING_SHEET_COLUMN_COUNT = 27;

/**
 * Shift a queued create_row proposal from the pre-J 27-column layout to the
 * current map by inserting an empty "Van needed for?" cell at index 9.
 * Already-migrated (28+) rows are returned unchanged.
 */
export function migrateProposedPlanningRow(
  row: string[] | null | undefined
): string[] | null {
  if (!row || !Array.isArray(row)) return row ?? null;
  if (row.length !== LEGACY_PLANNING_SHEET_COLUMN_COUNT) return row;
  const next = row.slice();
  next.splice(PLANNING_SHEET_COLUMNS.VAN_NEEDED_FOR, 0, '');
  return next;
}

export type VanNeededFor = 'transport' | 'refrigeration';

/** Parse the planning-sheet "Van needed for?" cell into the DB enum. */
export function parseVanNeededForCell(
  cell: string | undefined | null
): VanNeededFor | null {
  const v = (cell || '').trim().toLowerCase();
  if (!v) return null;
  // The sheet's dropdown: "Event Refrigeration" / "Just Transport" (older
  // rows: "Refrigeration" / "Transport").
  if (v.includes('refrig')) return 'refrigeration';
  if (v.includes('transport')) return 'transport';
  return null;
}

/** Format the DB enum for the planning-sheet "Van needed for?" cell. */
export function formatVanNeededForCell(
  value: string | null | undefined
): string {
  return formatVanNeededForSheet(value);
}

/**
 * Staffing format parser and generator
 *
 * Format specifications:
 * - The staffing column contains role assignments separated by role prefixes
 * - Format: "D: Name1, Name2, S: Name3, V: Name4, VD: Name5"
 * - A code with no colon is an open need, its number is how many:
 *   "V: Ann, V2" = Ann assigned, 2 more volunteers still needed (3 in all).
 *   This is the sheet's convention, read by its Apps Scripts.
 * - Each role can have multiple people assigned (comma-separated names)
 * - Each role can be:
 *   - Assigned with name(s): "D: John Doe, Jane Smith" (role needed, assigned to John and Jane)
 *   - Unassigned but needed: "D:" or "D: " (role needed but no one assigned)
 *   - Not needed: role is omitted from the string
 *
 * Roles:
 * - D: Driver (regular)
 * - VD: Van Driver (a separate need from D: never counted as a regular driver)
 * - S: Speaker
 * - V: Volunteer
 *
 * Examples:
 * - "D: John Doe, S: Jane Smith" = Driver assigned to John, Speaker assigned to Jane
 * - "D: John, Jane, S: Bob" = Drivers assigned to John AND Jane, Speaker assigned to Bob
 * - "D:, S:" = Driver and Speaker needed but unassigned
 * - "VD: Bob Jones, V:" = Van Driver assigned to Bob, Volunteer needed but unassigned
 * - "D: Katie, VD: Bob" = regular driver Katie AND van driver Bob. The van
 *   driver is a separate need: a VD entry never counts as a regular driver.
 * - "" = No roles needed
 *
 * Note: When parsing, VD must be checked before D to avoid false matches.
 * Note: Unassigned positions may include trailing space after colon (e.g., "D: ").
 * Note: Comma-separated names within a role are preserved as a single string.
 */
export interface StaffingInfo {
  /**
   * Regular drivers. `isVanDriver` means the event also needs a van driver,
   * a separate need written as its own "VD" entry (with `vanNames` when
   * someone is driving the van); it never changes how the drivers are written.
   */
  driver: { needed: boolean; assigned: string | null; isVanDriver: boolean; count?: number; names?: string[]; vanNames?: string[] };
  speaker: { needed: boolean; assigned: string | null; count?: number; names?: string[] };
  volunteer: { needed: boolean; assigned: string | null; count?: number; names?: string[] };
}

/** user_<ms>_<rand> (current), UUIDs, or bare numbers (legacy) are IDs; anything else is a typed name. */
export function assignmentLabelForUnknownId(idOrName: string): string {
  const v = (idOrName || '').trim();
  const looksLikeId =
    /^user_\d+_[a-z0-9]+$/i.test(v) ||
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v) ||
    /^\d+$/.test(v) ||
    /^(driver|volunteer|host-contact)-\d+$/i.test(v);
  return !v || looksLikeId ? 'Unknown' : v;
}

/**
 * Parse a staffing column string into structured staffing information.
 *
 * Delegates to parsePlanningStaffing (server/services/planning-sheet-row-update.ts)
 * so every place that reads the Staffing cell agrees. Handles "D: " (needed,
 * unassigned), multi-name lists ("D: Katie, Kim", "Katie & Kim"), VD, and the
 * letters-only format ("D, S, V") the old regex parser missed.
 *
 * See StaffingInfo documentation for format details.
 */
export function parseStaffingColumn(staffingStr: string): StaffingInfo {
  const p = parsePlanningStaffing(staffingStr);
  const joined = (names: string[]) => (names.length ? names.join(', ') : null);
  return {
    driver: { needed: p.driver.listed, assigned: joined(p.driver.names), isVanDriver: p.driver.van, ...(p.driver.vanNames.length ? { vanNames: p.driver.vanNames } : {}) },
    speaker: { needed: p.speaker.listed, assigned: joined(p.speaker.names) },
    volunteer: { needed: p.volunteer.listed, assigned: joined(p.volunteer.names) },
  };
}

/**
 * Format a StaffingInfo object into the string format for the Planning Sheet.
 *
 * Uses the sheet's own convention, which its Apps Scripts (weekly volunteer
 * email, needs email, calendar) and the red "still needed" formatting read:
 * - "V: Jane, Kim": who's filling the role (code WITH a colon)
 * - "V2": open spots still needed (code with NO colon, number = how many)
 * So 3 volunteers needed with Jane assigned is "V: Jane, V2"; 2 needed with
 * nobody yet is "V2"; fully staffed is just the names.
 *
 * Open spots = the role's `count` minus the assigned `names`. A role that's
 * needed with no names and no count gets one open spot ("V1"). Without
 * `count`/`names` (older callers) `assigned` is written as typed.
 *
 * See StaffingInfo documentation for complete format specification.
 */
export function formatStaffingColumn(staffing: StaffingInfo): string {
  const parts: string[] = [];

  const writeRole = (
    prefix: string,
    role: { needed: boolean; assigned: string | null; count?: number; names?: string[] }
  ) => {
    if (!role.needed) return;
    const names = role.names ?? (role.assigned ? [role.assigned] : []);
    let open = Math.max((role.count ?? 0) - names.length, 0);
    if (names.length === 0 && open === 0) open = 1;
    if (names.length > 0) parts.push(`${prefix}: ${names.join(', ')}`);
    if (open > 0) parts.push(`${prefix}${open}`);
  };

  // Regular drivers, then the van driver as its own entry ("VD: Sam", or
  // "VD1" while nobody is driving it). The van never fills a driver slot.
  writeRole('D', staffing.driver);
  if (staffing.driver.isVanDriver) {
    const vanNames = staffing.driver.vanNames ?? [];
    writeRole('VD', { needed: true, assigned: vanNames.join(', ') || null, count: Math.max(vanNames.length, 1), names: vanNames });
  }
  // Speaker (retired role; still written for old rows that have one)
  writeRole('S', staffing.speaker);
  // Volunteer
  writeRole('V', staffing.volunteer);

  return parts.join(', ');
}

/**
 * The Staffing cell's content for an event, given the display names of its
 * assigned drivers and of its assigned volunteers plus leftover speakers.
 *
 * - Speakers (a retired role) are written as volunteers: the sheet reads an
 *   "S" as a volunteer, so a separate "S" would add an extra volunteer on
 *   every sheet -> app -> sheet round trip. The caller merges volunteer and
 *   speaker assignments by ID, never by name: two different people can share
 *   a name and both must be written.
 * - A leftover unfilled speaker need (old completed events keep
 *   speakersNeeded) still shows as an open volunteer spot. It's max, not sum:
 *   reading the row back sets volunteersNeeded to the cell's total and never
 *   touches the speaker columns, so a sum would grow on every round trip.
 */
export function staffingInfoForEvent(
  e: {
    driversNeeded?: number | null;
    volunteersNeeded?: number | null;
    speakersNeeded?: number | null;
    vanDriverNeeded?: boolean | null;
    isDhlVan?: boolean | null;
  },
  driverNames: string[],
  volunteerNames: string[],
  /** Who drives the van: the linked van driver's name, else the typed one. */
  vanDriverNames: string[] = []
): StaffingInfo {
  const volunteerCount = Math.max(e.volunteersNeeded || 0, e.speakersNeeded || 0);
  return {
    driver: {
      needed: (e.driversNeeded || 0) > 0 || driverNames.length > 0,
      assigned: driverNames.length > 0 ? driverNames.join(', ') : null,
      // A DHL van comes with its own driver, so there's no van driver to find.
      isVanDriver: !!e.vanDriverNeeded && !e.isDhlVan,
      count: e.driversNeeded || 0,
      names: driverNames,
      vanNames: vanDriverNames,
    },
    speaker: { needed: false, assigned: null },
    volunteer: {
      needed: volunteerCount > 0 || volunteerNames.length > 0,
      assigned: volunteerNames.length > 0 ? volunteerNames.join(', ') : null,
      count: volunteerCount,
      names: volunteerNames,
    },
  };
}

/**
 * Planning Sheet row data - represents one row in the Planning Sheet
 */
export interface PlanningSheetRow {
  rowIndex: number;
  date: string;
  dayOfWeek: string;
  groupName: string;
  eventStartTime: string;
  eventEndTime: string;
  pickUpTime: string;
  pickUpNextDay: string;
  allDetails: string;
  vanBooked: string;
  vanNeededFor: string;
  staffing: string;
  staffingParsed: StaffingInfo;
  estimateSandwiches: string;
  deliOrPbj: string;
  finalSandwiches: string;
  totalInApp: string;
  followUpEmailSent: string;
  sentToolkit: string;
  contactName: string;
  email: string;
  phone: string;
  tspContact: string;
  address: string;
  recipientHost: string;
  afterEventNotes: string;
  cancelled: string;
  notes: string;
  /** AA: the sheet's per-row ID. Not notes. */
  syncId: string;
  /** AB: Planning/Contact Notes (sheet-owned). */
  unlabeledAB: string;
  /** TSP shopping: "Yes" or blank. */
  tspShopping?: string;
  /** The row exactly as the sheet has it (sheet layout), for cell-by-cell writes. */
  rawCells?: string[];
}

/**
 * Parse a date cell from the planning sheet.
 *
 * Handles the formats the team actually types: "1/15/26", "1/15/2026",
 * "01/15/2026" — and, because the year lives in the tab name ("2026 Groups")
 * rather than the cell, bare month/day values like "1/15" or "Jan 15".
 *
 * That last case matters: JS's native parser resolves a year-less date to
 * 2001. A row that parses as 2001 sorts before every real event, so if the
 * later-dated rows in the sheet are written that way, nothing looks "after"
 * the event being placed and ordered insertion silently degrades into
 * appending at the bottom of the sheet. `fallbackYear` supplies the year
 * those cells omit.
 */
export function parsePlanningSheetDate(
  dateStr: string,
  fallbackYear?: number
): Date | null {
  if (!dateStr || !dateStr.trim()) return null;
  const trimmed = dateStr.trim();

  // A trailing "?" or "*" marks a date the team hasn't confirmed yet. The date
  // itself still counts for ordering — treating the row as undated would hide
  // it from placement entirely.
  const cleaned = trimmed.replace(/[?*.\s]+$/, '');

  // ISO, in case a cell was pasted in from elsewhere.
  const iso = cleaned.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (iso) {
    return calendarDate(parseInt(iso[1], 10), parseInt(iso[2], 10), parseInt(iso[3], 10));
  }

  // M/D/YY, M/D/YYYY, or M/D with the year left off — the formats this sheet
  // uses. Matched as a whole rather than split on "/", because parseInt reads
  // "31x" as 31 and would let a mistyped cell pass as a real date.
  const numeric = cleaned.match(/^(\d{1,2})\/(\d{1,2})(?:\/(\d{2}|\d{4}))?$/);
  if (numeric) {
    const [, monthStr, dayStr, yearStr] = numeric;
    let year: number | null = null;
    if (yearStr) {
      year = parseInt(yearStr, 10);
      if (yearStr.length === 2) year += 2000; // "26" -> 2026
    } else if (fallbackYear) {
      year = fallbackYear; // "1/15" on the "2026 Groups" tab
    }
    if (year === null) return null;
    return calendarDate(year, parseInt(monthStr, 10), parseInt(dayStr, 10));
  }

  // Month-name formats ("Jan 15, 2026", "Jan 15") go through the native
  // parser. It is only trusted with text that names a month, because given
  // anything else it invents an answer — it reads "3//26" as March 26, 2001,
  // which would put a fabricated date into the ordering.
  if (!/[a-z]{3}/i.test(cleaned)) return null;

  const parsed = new Date(cleaned);
  if (isNaN(parsed.getTime())) return null;

  // The native parser rolls overflow forward too ("Feb 31, 2026" comes back as
  // March 3), so check the day it landed on is the day that was written.
  const writtenDay = cleaned.match(/\b(\d{1,2})\b/);
  if (writtenDay && parseInt(writtenDay[1], 10) !== parsed.getDate()) return null;

  // "Jan 15" with no year resolves to 2001, so use the sheet's year instead.
  // A year that IS written out is left exactly as typed even when it looks
  // wrong: a mistyped year has to show up as an outlier, not be quietly
  // corrected into looking correct.
  if (fallbackYear && !/\d{4}/.test(cleaned)) {
    return calendarDate(fallbackYear, parsed.getMonth() + 1, parsed.getDate());
  }

  return parsed;
}

/**
 * Build a date, rejecting day/month combinations that don't exist. The Date
 * constructor rolls overflow forward instead of complaining, so a typo like
 * "2/31/26" would otherwise sort as March 3 rather than being reported.
 */
function calendarDate(year: number, month: number, day: number): Date | null {
  const date = new Date(year, month - 1, day);
  if (
    date.getFullYear() !== year ||
    date.getMonth() !== month - 1 ||
    date.getDate() !== day
  ) {
    return null;
  }
  return date;
}

/**
 * Parse a time string like "2:00 PM" or "14:00" to minutes since midnight.
 * Returns null if the time string can't be parsed.
 */
export function parsePlanningSheetTime(timeStr: string): number | null {
  if (!timeStr || typeof timeStr !== 'string' || !timeStr.trim()) return null;

  // 12-hour format: "2:00 PM", "10:30 AM"
  const match12 = timeStr.trim().match(/^(\d{1,2}):(\d{2})\s*(AM|PM)$/i);
  if (match12) {
    let hours = parseInt(match12[1], 10);
    const minutes = parseInt(match12[2], 10);
    // These cells are hand-typed, so "13:00 PM" and "9:99" turn up. Reading
    // them as real times would quietly reorder same-day events.
    if (hours < 1 || hours > 12 || minutes > 59) return null;
    const ampm = match12[3].toUpperCase();
    if (ampm === 'PM' && hours !== 12) hours += 12;
    if (ampm === 'AM' && hours === 12) hours = 0;
    return hours * 60 + minutes;
  }

  // 24-hour format: "14:00", "09:30", "14:00:00"
  const match24 = timeStr.trim().match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
  if (match24) {
    const hours = parseInt(match24[1], 10);
    const minutes = parseInt(match24[2], 10);
    const seconds = match24[3] ? parseInt(match24[3], 10) : 0;
    if (hours > 23 || minutes > 59 || seconds > 59) return null;
    return hours * 60 + minutes;
  }

  // Local datetime string ("2026-01-15T14:00:00") — the shape pickupDateTime
  // is stored in, which is used as a last resort when ordering same-day rows.
  const matchDateTime = timeStr
    .trim()
    .match(/^\d{4}-\d{2}-\d{2}T(\d{1,2}):(\d{2})/);
  if (matchDateTime) {
    const hours = parseInt(matchDateTime[1], 10);
    const minutes = parseInt(matchDateTime[2], 10);
    if (hours > 23 || minutes > 59) return null;
    return hours * 60 + minutes;
  }

  return null;
}

export type SheetPlacementReason =
  /** Placed inside the "week of ..." block its date belongs to. */
  | 'insert_in_week_block'
  /** Dated before the first week the sheet covers. */
  | 'insert_before_first_week_block'
  /** Sheets with no week headers fall back to plain date order. */
  | 'insert_after_previous_event'
  | 'insert_before_later_event'
  | 'append_event_is_latest'
  | 'append_no_dated_rows';

export interface SheetPlacement {
  /** 1-based sheet row to insert at (existing rows shift down), or null to append. */
  insertBeforeRow: number | null;
  reason: SheetPlacementReason;
  /** One-line explanation, shown in the push preview/result and written to the logs. */
  note: string;
  totalRows: number;
  datedRows: number;
  /** Rows whose date cell has text in it that could not be read as a date. */
  unreadableDates: { rowIndex: number; value: string }[];
  /**
   * Rows sitting on the wrong side of the chosen position — the sheet says one
   * thing and their date says another. Usually a mistyped year.
   */
  outOfOrderRows: { rowIndex: number; date: string }[];
  /** The week block the row is going into, when the sheet is grouped by week. */
  weekBlock: { headerRow: number; label: string } | null;
  /**
   * Row whose formatting a newly inserted row should be given. Google can only
   * inherit formatting from a neighbour, and a new row frequently sits right
   * above or below a "week of" header — which is how a pushed event ended up
   * looking like a week header instead of an event.
   */
  formatFromRow: number | null;
  lastDatedRow: { rowIndex: number; date: string } | null;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** The sheet opens each week with a row reading "Week of Sep 7" and no date. */
const WEEK_HEADER_PATTERN = /^\s*week of\s+(.+?)\s*$/i;

interface WeekBlock {
  /** Row the "Week of ..." header itself sits on. */
  headerRow: number;
  label: string;
  start: Date;
  /** The week's rows: its events, plus any spare slots kept beneath them. */
  rows: PlanningSheetRow[];
}

/**
 * Split the sheet into the week blocks it is actually organised into.
 *
 * This grouping is what makes the sheet readable as a calendar, and it is the
 * sheet's own statement of which events belong to which week — much safer to
 * follow than inferring week boundaries from dates.
 */
function parseWeekBlocks(
  rows: PlanningSheetRow[],
  fallbackYear?: number
): WeekBlock[] {
  const blocks: WeekBlock[] = [];

  for (const row of rows) {
    const header = (row.dayOfWeek || '').match(WEEK_HEADER_PATTERN);
    const start = header ? parsePlanningSheetDate(header[1], fallbackYear) : null;
    if (header && start) {
      blocks.push({ headerRow: row.rowIndex, label: header[1], start, rows: [] });
    } else if (blocks.length) {
      blocks[blocks.length - 1].rows.push(row);
    }
  }

  // Week labels carry no year, so a tab covering one season starts with weeks
  // belonging to the previous year ("Week of Dec 29" above "Week of Jan 5") and
  // can end with weeks belonging to the next. Roll those so the blocks read in
  // the ascending order the sheet is kept in. Only a jump of half a year or
  // more is treated as a year boundary, so a merely mistyped header is left
  // alone rather than being thrown a year off.
  for (let i = 0; i < blocks.length; i++) {
    const neighbour = i === 0 ? blocks[1] : blocks[i - 1];
    if (!neighbour) continue;
    const backwards =
      i === 0
        ? blocks[0].start.getTime() - neighbour.start.getTime()
        : neighbour.start.getTime() - blocks[i].start.getTime();
    if (backwards > 180 * DAY_MS) {
      const shift = i === 0 ? -1 : 1;
      blocks[i].start = new Date(
        blocks[i].start.getFullYear() + shift,
        blocks[i].start.getMonth(),
        blocks[i].start.getDate()
      );
    }
  }

  return blocks;
}

interface DatedRow {
  row: PlanningSheetRow;
  /** True when this row belongs below the event being placed. */
  sortsAfter: boolean;
}

/** Read the rows that carry a usable date, and note the ones that don't. */
function readDatedRows(
  rows: PlanningSheetRow[],
  eventDate: Date,
  eventTimeMinutes: number | null,
  fallbackYear?: number
): { dated: DatedRow[]; unreadableDates: { rowIndex: number; value: string }[] } {
  const unreadableDates: { rowIndex: number; value: string }[] = [];
  const dated: DatedRow[] = [];

  for (const row of rows) {
    const rowDate = parsePlanningSheetDate(row.date, fallbackYear);
    if (!rowDate) {
      // No date means structure — a week header or a spare slot. Text that
      // isn't a readable date is different, and worth reporting.
      if (row.date && row.date.trim()) {
        unreadableDates.push({ rowIndex: row.rowIndex, value: row.date });
      }
      continue;
    }

    // Same-day rows are ordered by start time, falling back to pickup time; a
    // row with no readable time stays above.
    let sortsAfter = rowDate.getTime() > eventDate.getTime();
    if (
      !sortsAfter &&
      rowDate.getTime() === eventDate.getTime() &&
      eventTimeMinutes !== null
    ) {
      const rowTime =
        parsePlanningSheetTime(row.eventStartTime) ??
        parsePlanningSheetTime(row.pickUpTime);
      sortsAfter = rowTime !== null && eventTimeMinutes < rowTime;
    }

    dated.push({ row, sortsAfter });
  }

  return { dated, unreadableDates };
}

/**
 * Choose the split point that the fewest rows argue against: every row above it
 * that belongs below, plus every row below it that belongs above.
 *
 * Trusting one row instead is what made a single mistyped year so damaging — a
 * row typed as 2029 is "later" than everything, so scanning from the top for
 * the first later row stopped there on every push. Counting disagreements lets
 * hundreds of correct rows outvote one bad one.
 */
function chooseSplit(dated: DatedRow[]): { splitAfter: number; conflicts: number } {
  const totalEarlier = dated.filter((d) => !d.sortsAfter).length;
  let laterAbove = 0;
  let earlierAbove = 0;
  let best = { splitAfter: 0, conflicts: totalEarlier };

  for (let i = 0; i < dated.length; i++) {
    if (dated[i].sortsAfter) laterAbove++;
    else earlierAbove++;
    const conflicts = laterAbove + (totalEarlier - earlierAbove);
    // <= so that a tie resolves downward, below the rows it ties with.
    if (conflicts <= best.conflicts) best = { splitAfter: i + 1, conflicts };
  }

  return best;
}

/** The rows that disagree with the chosen split — usually a mistyped year. */
function conflictingRows(dated: DatedRow[], splitAfter: number) {
  return dated
    .filter((d, i) => (i < splitAfter ? d.sortsAfter : !d.sortsAfter))
    .map((d) => ({ rowIndex: d.row.rowIndex, date: d.row.date }));
}

/**
 * The nearest real event row to copy formatting from: the closest one above the
 * insertion point, or the closest below when the row is going in at the top.
 */
function formatModelRow(dated: DatedRow[], target: number): number | null {
  let above: number | null = null;
  let below: number | null = null;
  for (const { row } of dated) {
    if (row.rowIndex < target) above = row.rowIndex;
    else if (below === null) below = row.rowIndex;
  }
  return above ?? below;
}

function describeRow(row: PlanningSheetRow) {
  return `${row.date} ${row.groupName}`.trim();
}

/**
 * Work out where a new row belongs so the sheet stays readable as a calendar.
 *
 * The sheet is grouped into weeks: a row reading "Week of Sep 7" opens each
 * week, its events follow in date order, and spare slots sit beneath them. So
 * the job is to find the week the event belongs to and order it within that
 * week — not to scan the whole sheet for a neighbouring date. Scanning is what
 * puts the first event of a week above its own header, at the foot of the
 * previous week, and the last event of a week below the next header.
 *
 * Sheets with no week headers fall back to plain date order.
 */
export function computeSheetPlacement(
  rows: PlanningSheetRow[],
  eventDate: Date,
  options: { eventTime?: string | null; fallbackYear?: number } = {}
): SheetPlacement {
  const { eventTime = null, fallbackYear } = options;
  const eventTimeMinutes =
    typeof eventTime === 'string' ? parsePlanningSheetTime(eventTime) : null;

  // Reported sheet-wide, so a bad cell anywhere still gets surfaced even when
  // placement only needed to look at one week.
  const { dated: allDated, unreadableDates } = readDatedRows(
    rows,
    eventDate,
    eventTimeMinutes,
    fallbackYear
  );

  const lastDated = allDated[allDated.length - 1]?.row ?? null;
  const shared = {
    totalRows: rows.length,
    datedRows: allDated.length,
    unreadableDates,
    lastDatedRow: lastDated
      ? { rowIndex: lastDated.rowIndex, date: lastDated.date }
      : null,
  };

  // Only used where unreadable cells actually explain the outcome. Reporting
  // them on every push was noise: the sheet repeats its column headings
  // part-way down, and dates that aren't settled yet are written as "TBD".
  const unreadableSuffix = unreadableDates.length
    ? ` ${unreadableDates.length} row(s) have a date cell that could not be read (e.g. row ${unreadableDates[0].rowIndex}: "${unreadableDates[0].value}").`
    : '';

  const blocks = parseWeekBlocks(rows, fallbackYear);
  const lastSheetRow = rows[rows.length - 1]?.rowIndex ?? 0;

  if (blocks.length > 0) {
    // The week the event belongs to: the last one starting on or before it.
    let block: WeekBlock | null = null;
    for (const candidate of blocks) {
      if (
        candidate.start.getTime() <= eventDate.getTime() &&
        (!block || candidate.start.getTime() >= block.start.getTime())
      ) {
        block = candidate;
      }
    }

    if (!block) {
      const first = blocks[0];
      return {
        ...shared,
        insertBeforeRow: first.headerRow,
        reason: 'insert_before_first_week_block',
        formatFromRow: formatModelRow(allDated, first.headerRow),
        note: `Inserting at row ${first.headerRow}, above "Week of ${first.label}" — this event is dated before the first week in the sheet.`,
        outOfOrderRows: [],
        weekBlock: null,
      };
    }

    const weekBlock = { headerRow: block.headerRow, label: block.label };
    const following = blocks.find((b) => b.headerRow > block!.headerRow) ?? null;

    const { dated } = readDatedRows(
      block.rows,
      eventDate,
      eventTimeMinutes,
      fallbackYear
    );
    const { splitAfter } = chooseSplit(dated);
    const outOfOrderRows = conflictingRows(dated, splitAfter);
    const disorderSuffix = outOfOrderRows.length
      ? ` Heads up: ${outOfOrderRows.length} row(s) in this week are dated on the wrong side of this position — check row ${outOfOrderRows[0].rowIndex} ("${outOfOrderRows[0].date}"). A mistyped year there pulls events out of place.`
      : '';

    const anchor = splitAfter > 0 ? dated[splitAfter - 1].row : null;
    let target: number;
    let position: string;

    if (anchor) {
      target = anchor.rowIndex + 1;
      position = `directly after "${describeRow(anchor)}"`;
    } else if (dated.length > 0) {
      target = dated[0].row.rowIndex;
      position = `at the top of that week, ahead of "${describeRow(dated[0].row)}"`;
    } else {
      target = block.headerRow + 1;
      position = 'as the first event of that week';
    }

    if (!following && target > lastSheetRow) {
      return {
        ...shared,
        insertBeforeRow: null,
        reason: 'append_event_is_latest',
        formatFromRow: formatModelRow(allDated, lastSheetRow + 1),
        note: `Appending to the end: this event is later than every row in the sheet, in the last week it covers ("Week of ${block.label}").${disorderSuffix}`,
        outOfOrderRows,
        weekBlock,
      };
    }

    return {
      ...shared,
      insertBeforeRow: target,
      reason: 'insert_in_week_block',
      // Prefer a row from this same week, so anything the team formats per
      // week carries over; otherwise the nearest event row anywhere.
      formatFromRow: formatModelRow(dated, target) ?? formatModelRow(allDated, target),
      note: `Inserting at row ${target}, in the "Week of ${block.label}" block, ${position}.${disorderSuffix}`,
      outOfOrderRows,
      weekBlock,
    };
  }

  // ---- No week headers: fall back to plain date order across the sheet. ----

  if (allDated.length === 0) {
    return {
      ...shared,
      insertBeforeRow: null,
      reason: 'append_no_dated_rows',
      formatFromRow: null,
      note: `Appending to the end: none of the ${rows.length} rows read back with a usable date.${unreadableSuffix}`,
      outOfOrderRows: [],
      weekBlock: null,
    };
  }

  const { splitAfter } = chooseSplit(allDated);
  const outOfOrderRows = conflictingRows(allDated, splitAfter);
  const disorderSuffix = outOfOrderRows.length
    ? ` Heads up: ${outOfOrderRows.length} row(s) are dated on the wrong side of this position — check row ${outOfOrderRows[0].rowIndex} ("${outOfOrderRows[0].date}"). A mistyped year there pulls pushed events out of place.`
    : '';

  const anchor = splitAfter > 0 ? allDated[splitAfter - 1].row : null;
  const following = splitAfter < allDated.length ? allDated[splitAfter].row : null;

  if (!anchor) {
    return {
      ...shared,
      insertBeforeRow: following!.rowIndex,
      reason: 'insert_before_later_event',
      formatFromRow: formatModelRow(allDated, following!.rowIndex),
      note: `Inserting at row ${following!.rowIndex}, ahead of "${describeRow(following!)}" — nothing in the sheet is dated earlier.${disorderSuffix}${unreadableSuffix}`,
      outOfOrderRows,
      weekBlock: null,
    };
  }

  if (!following && anchor.rowIndex === lastSheetRow) {
    return {
      ...shared,
      insertBeforeRow: null,
      reason: 'append_event_is_latest',
      formatFromRow: formatModelRow(allDated, lastSheetRow + 1),
      note: `Appending to the end: this event is later than every row in the sheet (the last one is ${anchor.date}, row ${anchor.rowIndex}).${disorderSuffix}${unreadableSuffix}`,
      outOfOrderRows,
      weekBlock: null,
    };
  }

  const target = anchor.rowIndex + 1;
  const closingRows = following ? following.rowIndex - target : 0;

  return {
    ...shared,
    insertBeforeRow: target,
    reason: 'insert_after_previous_event',
    formatFromRow: formatModelRow(allDated, target),
    note: `Inserting at row ${target}, directly after "${describeRow(anchor)}".${
      closingRows > 0
        ? ` That keeps it above the ${closingRows} row(s) that follow before the next event.`
        : ''
    }${disorderSuffix}${unreadableSuffix}`,
    outOfOrderRows,
    weekBlock: null,
  };
}

/**
 * Planning Sheet Sync Service
 * Handles reading from and proposing changes to the Planning/Schedule Google Sheet
 *
 * IMPORTANT: This is SEPARATE from the Squarespace form responses sync.
 * This syncs with the team's planning sheet where scheduled events are tracked.
 */
export class PlanningSheetSyncService {
  private auth!: JWT;
  private sheets: any;
  private spreadsheetId: string;
  private worksheetName: string;

  constructor(spreadsheetId: string, worksheetName: string = 'Schedule') {
    this.spreadsheetId = spreadsheetId;
    this.worksheetName = worksheetName;
  }

  private getSheetRange(a1Range: string) {
    const safeSheetName = this.worksheetName.replace(/'/g, "''");
    return `'${safeSheetName}'!${a1Range}`;
  }

  private async ensureInitialized() {
    if (!this.sheets) {
      await this.initializeAuth();
    }
  }

  private async initializeAuth() {
    const rawPrivateKey = process.env.GOOGLE_PRIVATE_KEY;
    if (!rawPrivateKey || !process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL) {
      throw new Error('Google Sheets credentials not configured');
    }

    // Handle escaped newlines in private key
    let cleanPrivateKey = rawPrivateKey;
    if (cleanPrivateKey.includes('\\n')) {
      cleanPrivateKey = cleanPrivateKey.replace(/\\n/g, '\n');
    }
    cleanPrivateKey = cleanPrivateKey
      .replace(/\\r\\n/g, '\n')
      .replace(/\\r/g, '\n')
      .replace(/\r\n/g, '\n')
      .replace(/\r/g, '\n');

    // Handle single-line key format
    if (
      !cleanPrivateKey.includes('\n') &&
      cleanPrivateKey.includes('-----BEGIN PRIVATE KEY-----')
    ) {
      const beginMarker = '-----BEGIN PRIVATE KEY-----';
      const endMarker = '-----END PRIVATE KEY-----';
      const beginIndex = cleanPrivateKey.indexOf(beginMarker);
      const endIndex = cleanPrivateKey.indexOf(endMarker);

      if (beginIndex !== -1 && endIndex !== -1) {
        const keyContent = cleanPrivateKey
          .substring(beginIndex + beginMarker.length, endIndex)
          .trim();

        const lines = [beginMarker];
        for (let i = 0; i < keyContent.length; i += 64) {
          lines.push(keyContent.substring(i, i + 64));
        }
        lines.push(endMarker);
        cleanPrivateKey = lines.join('\n');
      }
    }

    this.auth = new google.auth.JWT(
      process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL,
      undefined,
      cleanPrivateKey,
      [
        'https://www.googleapis.com/auth/spreadsheets',
        'https://www.googleapis.com/auth/drive',
      ]
    );

    this.sheets = google.sheets({ version: 'v4', auth: this.auth });
  }

  /**
   * Read all rows from the Planning Sheet
   */
  /**
   * Row 1 of the sheet, mapped onto the logical columns. Read fresh for every
   * read and write, so a renamed or moved column is picked up right away.
   */
  private async readHeaderMap(): Promise<PlanningHeaderMap> {
    await this.ensureInitialized();
    const response = await this.sheets.spreadsheets.values.get({
      spreadsheetId: this.spreadsheetId,
      range: this.getSheetRange(`1:1`),
    });
    return resolvePlanningHeaders(response.data.values?.[0] || []);
  }

  /**
   * The logical columns a push can actually write on this sheet: the app's
   * own columns that the header row has. The push preview only compares these,
   * so a column the sheet doesn't have (e.g. "TSP Shopping" before it's added)
   * isn't shown as a difference that never clears.
   */
  async getWritableColumns(): Promise<number[]> {
    return writableColumnsOf(await this.readHeaderMap());
  }

  /**
   * The writable columns from the header row the last readPlanningSheet()
   * already fetched (no extra request, so it can't fail separately from the
   * rows it describes). null before any read.
   */
  writableColumnsFromLastRead(): number[] | null {
    return this.lastReadHeaderMap ? writableColumnsOf(this.lastReadHeaderMap) : null;
  }

  private lastReadHeaderMap: PlanningHeaderMap | null = null;

  async readPlanningSheet(): Promise<PlanningSheetRow[]> {
    await this.ensureInitialized();

    // Header row + data in one read, so the map and the rows match.
    const response = await this.sheets.spreadsheets.values.get({
      spreadsheetId: this.spreadsheetId,
      range: this.getSheetRange(`A1:${SHEET_READ_LAST_COLUMN}`),
    });

    const all: string[][] = response.data.values || [];
    const headerMap = resolvePlanningHeaders(all[0] || []);
    this.lastReadHeaderMap = headerMap;
    const rows = all.slice(1);
    logger.log(`Read ${rows.length} rows from Planning Sheet`);

    return rows.map((rawCells: string[], index: number) => {
      const row = toLogicalRow(rawCells, headerMap, PLANNING_SHEET_COLUMN_COUNT);
      const staffingStr = row[PLANNING_SHEET_COLUMNS.STAFFING] || '';
      return {
        rowIndex: index + 2, // +2 because we start at A2 and arrays are 0-indexed
        date: row[PLANNING_SHEET_COLUMNS.DATE] || '',
        dayOfWeek: row[PLANNING_SHEET_COLUMNS.DAY_OF_WEEK] || '',
        groupName: row[PLANNING_SHEET_COLUMNS.GROUP_NAME] || '',
        eventStartTime: row[PLANNING_SHEET_COLUMNS.EVENT_START_TIME] || '',
        eventEndTime: row[PLANNING_SHEET_COLUMNS.EVENT_END_TIME] || '',
        pickUpTime: row[PLANNING_SHEET_COLUMNS.PICK_UP_TIME] || '',
        pickUpNextDay: row[PLANNING_SHEET_COLUMNS.PICK_UP_NEXT_DAY] || '',
        allDetails: row[PLANNING_SHEET_COLUMNS.ALL_DETAILS] || '',
        vanBooked: row[PLANNING_SHEET_COLUMNS.VAN_BOOKED] || '',
        vanNeededFor: row[PLANNING_SHEET_COLUMNS.VAN_NEEDED_FOR] || '',
        staffing: staffingStr,
        staffingParsed: parseStaffingColumn(staffingStr),
        estimateSandwiches: row[PLANNING_SHEET_COLUMNS.ESTIMATE_SANDWICHES] || '',
        deliOrPbj: row[PLANNING_SHEET_COLUMNS.DELI_OR_PBJ] || '',
        finalSandwiches: row[PLANNING_SHEET_COLUMNS.FINAL_SANDWICHES] || '',
        totalInApp: row[PLANNING_SHEET_COLUMNS.TOTAL_IN_APP] || '',
        followUpEmailSent: row[PLANNING_SHEET_COLUMNS.FOLLOW_UP_EMAIL_SENT] || '',
        sentToolkit: row[PLANNING_SHEET_COLUMNS.SENT_TOOLKIT] || '',
        contactName: row[PLANNING_SHEET_COLUMNS.CONTACT_NAME] || '',
        email: row[PLANNING_SHEET_COLUMNS.EMAIL] || '',
        phone: row[PLANNING_SHEET_COLUMNS.PHONE] || '',
        tspContact: row[PLANNING_SHEET_COLUMNS.TSP_CONTACT] || '',
        address: row[PLANNING_SHEET_COLUMNS.ADDRESS] || '',
        recipientHost: row[PLANNING_SHEET_COLUMNS.RECIPIENT_HOST] || '',
        afterEventNotes: row[PLANNING_SHEET_COLUMNS.AFTER_EVENT_NOTES] || '',
        cancelled: row[PLANNING_SHEET_COLUMNS.CANCELLED] || '',
        notes: row[PLANNING_SHEET_COLUMNS.NOTES] || '',
        syncId: row[PLANNING_SHEET_COLUMNS.SYNC_ID] || '',
        unlabeledAB: row[PLANNING_SHEET_COLUMNS.UNLABELED_AB] || '',
        tspShopping: row[PLANNING_SHEET_COLUMNS.TSP_SHOPPING] || '',
        rawCells,
      };
    });
  }

  /**
   * Convert an EventRequest from the app into a Planning Sheet row (logical
   * column order). `existingRow` is the sheet's current row in the same order,
   * when there is one: Details is the planner's column, so the app only
   * replaces its own "Expected attendees:" line in it.
   */
  async eventToSheetRow(eventId: number, existingRow?: string[] | null): Promise<string[] | null> {
    const event = await db
      .select()
      .from(eventRequests)
      .where(eq(eventRequests.id, eventId))
      .limit(1);

    if (!event || event.length === 0) {
      return null;
    }

    const e = event[0];

    // Get assigned driver/speaker/volunteer names
    const driverNames = await this.getAssignedNames(e.assignedDriverIds || []);

    // Resolve TSP contact - either customTspContact (free text) or
    // tspContact (user ID). The planning sheet TSP Contact column only
    // holds first names by convention (the team recognizes Katie/Kim/
    // Christine etc.), so strip everything after the first whitespace.
    // This is intentionally simple: "Kim Long" → "Kim", "Katie" → "Katie",
    // "Kim L." → "Kim". If someone has a two-word first name we'd lose
    // the second word, but that hasn't come up and the sheet convention
    // is single token.
    const toFirstName = (raw: string): string => {
      const trimmed = (raw || '').trim();
      if (!trimmed) return '';
      return trimmed.split(/\s+/)[0];
    };
    let tspContactName = '';
    if (e.customTspContact) {
      tspContactName = toFirstName(e.customTspContact);
    } else if (e.tspContact) {
      const names = await this.getAssignedNames([e.tspContact]);
      tspContactName = toFirstName(names[0] || e.tspContact);
    }

    // Build staffing string. Leftover speakers (a retired role) are merged
    // into volunteers by ID; see staffingInfoForEvent.
    const staffVolunteerIds = Array.from(
      new Set([...(e.assignedVolunteerIds || []), ...(e.assignedSpeakerIds || [])].filter(Boolean))
    );
    const linkedVanName = e.assignedVanDriverId ? (await this.getAssignedNames([e.assignedVanDriverId]))[0] : '';
    const vanDriverName =
      linkedVanName && linkedVanName !== 'Unknown' ? linkedVanName : (e.customVanDriverName || '').trim();
    const staffing = staffingInfoForEvent(
      e,
      driverNames,
      staffVolunteerIds.length ? await this.getAssignedNames(staffVolunteerIds) : [],
      vanDriverName ? [vanDriverName] : []
    );

    // Format date with 2-digit year (M/D/YY)
    const eventDate = getEffectiveEventDate(e);
    const eventDateObj = eventDate ? new Date(eventDate) : null;
    const dateStr = eventDateObj ? eventDateObj.toLocaleDateString('en-US', {
      month: 'numeric',
      day: 'numeric',
      year: '2-digit'
    }) : '';

    const dayOfWeek = eventDateObj ? eventDateObj.toLocaleDateString('en-US', {
      weekday: 'long'
    }) : '';

    const formatTime12Hour = formatSheetTime;

    // Format sandwich types for the planning sheet using the canonical
    // user-facing label from constants.ts SANDWICH_TYPES. The raw stored
    // values include "deli_turkey" and "deli_ham" (because turkey/ham
    // are deli sub-types in our taxonomy), but the planning sheet
    // column has conditional formatting that expects the bare label —
    // "Deli", "PB&J" (the sheet's data validation rejects "PBJ") — not "Deli_turkey" or "Deli,
    // Turkey". Map raw → label explicitly.
    const sandwichTypes = e.sandwichTypes as Array<{ type: string; quantity?: number }> | null;
    // The types are Deli and PB&J only; older meat-specific types go out as Deli.
    const SANDWICH_TYPE_LABELS: Record<string, string> = {
      pbj: 'PB&J',
      'pb&j': 'PB&J',
      deli: 'Deli',
      deli_turkey: 'Deli',
      turkey: 'Deli',
      deli_ham: 'Deli',
      ham: 'Deli',
      chicken: 'Deli',
      unknown: '',
    };
    const formatSandwichType = (type: string): string => {
      const lower = (type || '').toLowerCase();
      if (lower in SANDWICH_TYPE_LABELS) return SANDWICH_TYPE_LABELS[lower];
      // Fallback for any unknown future type: capitalize first letter.
      return type.charAt(0).toUpperCase() + type.slice(1).toLowerCase();
    };
    // Dedupe so an event tagged with both "deli" and "deli_turkey"
    // doesn't render "Deli, Turkey" — pick the more specific label and
    // drop the empties.
    const deliOrPbj = sandwichTypes
      ? Array.from(
          new Set(
            sandwichTypes
              .map((st) => formatSandwichType(st.type))
              .filter((label) => label.length > 0),
          ),
        ).join(', ')
      : '';

    // Build the row array matching column order
    const row: string[] = new Array(PLANNING_SHEET_COLUMN_COUNT).fill('');
    row[PLANNING_SHEET_COLUMNS.DATE] = dateStr;
    row[PLANNING_SHEET_COLUMNS.DAY_OF_WEEK] = dayOfWeek;
    // Organization then department, space-separated, no dash.
    row[PLANNING_SHEET_COLUMNS.GROUP_NAME] = planningSheetGroupName(e.organizationName, e.department);
    row[PLANNING_SHEET_COLUMNS.EVENT_START_TIME] = formatTime12Hour(e.eventStartTime);
    row[PLANNING_SHEET_COLUMNS.EVENT_END_TIME] = formatTime12Hour(e.eventEndTime);
    // F: N/D (+ next-day time), or the pickup time when it differs from the
    // end time (or there's no end time). G: Y / O / blank.
    row[PLANNING_SHEET_COLUMNS.PICK_UP_TIME] = formatPickupCell(e as any);
    row[PLANNING_SHEET_COLUMNS.PICK_UP_NEXT_DAY] = formatNextDayCell(e as any);
    // H (Details) is the planner's; the app manages only its attendee line.
    row[PLANNING_SHEET_COLUMNS.ALL_DETAILS] = mergeAttendeeLine(
      existingRow?.[PLANNING_SHEET_COLUMNS.ALL_DETAILS] ?? '',
      attendeeLine(e as any),
    );
    // I: the van time of day (AM / Mid Day / PM / All Day), blank while the
    // van is pending the events team's OK, so the sheet never shows it booked.
    row[PLANNING_SHEET_COLUMNS.VAN_BOOKED] = e.vanDriverNeeded && !(await this.vanPendingFor(e))
      ? formatVanTimeCell(effectiveVanTime(e as any).value)
      : '';
    row[PLANNING_SHEET_COLUMNS.VAN_NEEDED_FOR] = e.vanDriverNeeded ? formatVanNeededForCell(e.vanNeededFor) : '';
    row[PLANNING_SHEET_COLUMNS.STAFFING] = formatStaffingColumn(staffing);
    // A live range goes to the sheet as "min-max" (it used to export blank,
    // or only the midpoint); otherwise the exact count.
    {
      const total = totalFromFields(e as any);
      row[PLANNING_SHEET_COLUMNS.ESTIMATE_SANDWICHES] = !total
        ? ''
        : total.min === total.max
          ? String(total.min)
          : `${total.min}-${total.max}`;
    }
    row[PLANNING_SHEET_COLUMNS.DELI_OR_PBJ] = deliOrPbj;
    // Final sandwich count written to the sheet is intentionally the event's
    // own actualSandwichCount reference field — NOT a total derived from the
    // sandwich_collections log. In this org's workflow that field is a manual,
    // for-reference-only number that does NOT feed the official sandwich count;
    // official totals live solely in sandwich_collections. Whatever number is
    // in the app here is meant to overrule the sheet on push. Do not "fix" this
    // to compute from sandwich_collections — that would risk corrupting the
    // official count records. Only show it if it's a positive number.
    row[PLANNING_SHEET_COLUMNS.FINAL_SANDWICHES] = (e.actualSandwichCount && e.actualSandwichCount > 0) ? e.actualSandwichCount.toString() : '';
    // P "Follow-up email sent" and "Toolkit Sent" are sheet-owned: nothing written.
    // Contact columns carry both contacts: "Primary; Backup".
    row[PLANNING_SHEET_COLUMNS.CONTACT_NAME] = joinContacts(
      `${e.firstName || ''} ${e.lastName || ''}`.trim(),
      `${(e as any).backupContactFirstName || ''} ${(e as any).backupContactLastName || ''}`.trim(),
    );
    row[PLANNING_SHEET_COLUMNS.EMAIL] = joinContacts(e.email, (e as any).backupContactEmail);
    row[PLANNING_SHEET_COLUMNS.PHONE] = joinContacts(e.phone, (e as any).backupContactPhone);
    row[PLANNING_SHEET_COLUMNS.TSP_CONTACT] = tspContactName;
    row[PLANNING_SHEET_COLUMNS.ADDRESS] = e.eventAddress || '';
    row[PLANNING_SHEET_COLUMNS.RECIPIENT_HOST] = e.deliveryDestination || '';
    row[PLANNING_SHEET_COLUMNS.AFTER_EVENT_NOTES] = e.followUpNotes || '';
    row[PLANNING_SHEET_COLUMNS.CANCELLED] = e.status === 'cancelled' ? 'Yes' : '';
    row[PLANNING_SHEET_COLUMNS.TSP_SHOPPING] = (e as any).isTspShopped === true ? 'Yes' : '';
    // Z ("blank column"), sync_id and AB (Planning/Contact Notes) are
    // sheet-owned: never written (see APP_WRITTEN_COLUMNS).

    return row;
  }

  /** Whether the event's van is pending the events team's OK (shared/van-rules.ts). */
  private async vanPendingFor(e: any): Promise<boolean> {
    if (!usesTspVan(e) || e.vanTeamOk === true) return false;
    const date = getEffectiveEventDate(e);
    if (!date) return false;
    try {
      const { getOtherVanRequestsOnDate } = await import('./services/event-conflict-detection');
      const { otherEvents } = await getOtherVanRequestsOnDate(new Date(date as string | Date), e.id, { throwOnError: true });
      return vanIsPending(e, otherEvents as any);
    } catch (error) {
      // Can't tell whether another event shares the van: leave the van cell
      // blank (treat as pending) rather than show the van as booked.
      logger.warn(`[PlanningSheet] Could not check same-day vans for event ${e.id}; leaving the van time blank.`, error);
      return true;
    }
  }

  /**
   * Get display names for assigned user IDs
   */
  private async getAssignedNames(userIds: string[]): Promise<string[]> {
    if (!userIds || userIds.length === 0) return [];

    // Assignees can be team members OR people from the Drivers, Volunteers
    // and Host Contacts directories ("443", "volunteer-12", "host-contact-5"),
    // whatever the assignment picker saved. Look them all up.
    const byId = indexPeople(await loadAssigneesByIds(userIds));

    // Return names in the same order as userIds. Assignment columns also hold
    // free-text names (people typed on the sheet who don't match anyone);
    // write those back as typed so they survive the round trip. Only something
    // that looks like an ID with no matching person becomes "Unknown".
    return userIds.map((id) => {
      const person = byId.get(id);
      if (person) {
        return person.displayName || `${person.firstName || ''} ${person.lastName || ''}`.trim() || 'Unknown';
      }
      return assignmentLabelForUnknownId(extractNameFromAssignmentId(id) ?? id);
    });
  }

  /**
   * Propose adding a new row to the Planning Sheet
   * Does NOT write to the sheet - creates a proposal for human review
   */
  async proposeNewRow(
    eventId: number,
    proposedBy: string,
    reason: string = 'Event scheduled'
  ): Promise<{ success: boolean; proposalId?: number; message: string }> {
    try {
      const rowData = await this.eventToSheetRow(eventId);
      if (!rowData) {
        return { success: false, message: 'Event not found' };
      }

      // Create the proposal
      const [proposal] = await db
        .insert(proposedSheetChanges)
        .values({
          eventRequestId: eventId,
          targetSheetId: this.spreadsheetId,
          targetSheetName: this.worksheetName,
          targetRowIndex: null, // New row, no existing index
          changeType: 'create_row',
          proposedRowData: rowData,
          proposedBy,
          proposalReason: reason,
          status: 'pending',
          columnMapping: PLANNING_SHEET_COLUMNS,
        })
        .returning({ id: proposedSheetChanges.id });

      logger.log(`Created proposal ${proposal.id} for new row in Planning Sheet`);
      return {
        success: true,
        proposalId: proposal.id,
        message: 'Proposed new row for review'
      };
    } catch (error) {
      logger.error('Error creating new row proposal:', error);
      return {
        success: false,
        message: `Failed to create proposal: ${error instanceof Error ? error.message : 'Unknown error'}`
      };
    }
  }

  /**
   * Propose updating a specific cell in the Planning Sheet
   * Does NOT write to the sheet - creates a proposal for human review
   */
  async proposeCellUpdate(
    eventId: number,
    rowIndex: number,
    fieldName: string,
    currentValue: string,
    proposedValue: string,
    proposedBy: string,
    reason: string
  ): Promise<{ success: boolean; proposalId?: number; message: string }> {
    try {
      const [proposal] = await db
        .insert(proposedSheetChanges)
        .values({
          eventRequestId: eventId,
          targetSheetId: this.spreadsheetId,
          targetSheetName: this.worksheetName,
          targetRowIndex: rowIndex,
          changeType: 'update_cell',
          fieldName,
          currentValue,
          proposedValue,
          proposedBy,
          proposalReason: reason,
          status: 'pending',
          columnMapping: PLANNING_SHEET_COLUMNS,
        })
        .returning({ id: proposedSheetChanges.id });

      logger.log(`Created proposal ${proposal.id} for cell update at row ${rowIndex}, field ${fieldName}`);
      return {
        success: true,
        proposalId: proposal.id,
        message: 'Proposed cell update for review'
      };
    } catch (error) {
      logger.error('Error creating cell update proposal:', error);
      return {
        success: false,
        message: `Failed to create proposal: ${error instanceof Error ? error.message : 'Unknown error'}`
      };
    }
  }

  /**
   * Get all pending proposals
   */
  async getPendingProposals(): Promise<any[]> {
    return db
      .select()
      .from(proposedSheetChanges)
      .where(eq(proposedSheetChanges.status, 'pending'))
      .orderBy(desc(proposedSheetChanges.proposedAt));
  }

  /**
   * Apply an approved proposal to the sheet
   * This is the ONLY function that actually writes to Google Sheets
   */
  async applyApprovedProposal(
    proposalId: number,
    reviewedBy: string
  ): Promise<{ success: boolean; message: string }> {
    try {
      await this.ensureInitialized();

      // Get the proposal
      const [proposal] = await db
        .select()
        .from(proposedSheetChanges)
        .where(eq(proposedSheetChanges.id, proposalId))
        .limit(1);

      if (!proposal) {
        return { success: false, message: 'Proposal not found' };
      }

      if (proposal.status !== 'pending' && proposal.status !== 'approved') {
        return { success: false, message: `Cannot apply proposal with status: ${proposal.status}` };
      }

      // A proposal is tied to the tab it was made for (a cell update stores a
      // row number on that tab). If the configured tab has changed since, e.g.
      // "2026 Groups" -> "2027 Groups", applying it here would write into
      // an unrelated row or the wrong year's tab. Refuse and leave it pending.
      const tabMismatch = proposalTabMismatch(proposal.targetSheetName, this.worksheetName);
      if (tabMismatch) {
        return { success: false, message: tabMismatch };
      }

      // Mark as approved first
      await db
        .update(proposedSheetChanges)
        .set({
          status: 'approved',
          reviewedBy,
          reviewedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(proposedSheetChanges.id, proposalId));

      // Apply the change based on type
      let result: { success: boolean; message: string };

      if (proposal.changeType === 'create_row') {
        result = await this.applyNewRow(proposal);
      } else if (proposal.changeType === 'update_cell') {
        result = await this.applyCellUpdate(proposal);
      } else {
        result = { success: false, message: `Unknown change type: ${proposal.changeType}` };
      }

      // Update proposal status based on result
      await db
        .update(proposedSheetChanges)
        .set({
          status: result.success ? 'applied' : 'failed',
          appliedAt: result.success ? new Date() : null,
          applyError: result.success ? null : result.message,
          updatedAt: new Date(),
        })
        .where(eq(proposedSheetChanges.id, proposalId));

      return result;
    } catch (error) {
      logger.error('Error applying approved proposal:', error);

      // Mark as failed
      await db
        .update(proposedSheetChanges)
        .set({
          status: 'failed',
          applyError: error instanceof Error ? error.message : 'Unknown error',
          updatedAt: new Date(),
        })
        .where(eq(proposedSheetChanges.id, proposalId));

      return {
        success: false,
        message: `Failed to apply: ${error instanceof Error ? error.message : 'Unknown error'}`
      };
    }
  }

  /**
   * Apply a new row to the sheet, in date order like the manual push does.
   * (This path used to append unconditionally, which dropped every approved
   * proposal at the bottom of the sheet regardless of its date.)
   */
  private async applyNewRow(proposal: any): Promise<{ success: boolean; message: string }> {
    const originalRow = proposal.proposedRowData as string[];
    const migrated = migrateProposedPlanningRow(originalRow);
    if (!migrated || !Array.isArray(migrated)) {
      return { success: false, message: 'Invalid row data in proposal' };
    }
    // Proposals queued before the sheet-owned columns existed still carry the
    // old Social Post (P) / Waiting On (AB) values. A new row never writes
    // sheet-owned cells, whenever the proposal was made.
    const rowData = blankSheetOwnedColumns(migrated);
    if (originalRow && rowData.length !== originalRow.length) {
      try {
        await db
          .update(proposedSheetChanges)
          .set({ proposedRowData: rowData, updatedAt: new Date() })
          .where(eq(proposedSheetChanges.id, proposal.id));
      } catch (error) {
        logger.warn(
          `Could not persist migrated proposal row for ${proposal.id}: ${
            error instanceof Error ? error.message : String(error)
          }`
        );
      }
    }

    const eventId: number | null = proposal.eventRequestId ?? null;
    if (eventId) {
      const elsewhere = await this.findRowOnOtherTab(eventId);
      if (elsewhere) {
        return { success: false, message: rowOnOtherTabMessage(elsewhere, this.worksheetName) };
      }
    }
    const newSyncId = eventId ? await this.newRowSyncId() : null;

    const rowDate = this.parseSheetDate(rowData[PLANNING_SHEET_COLUMNS.DATE] || '');
    const placement = rowDate
      ? await this.findPlacement(
          rowDate,
          // Same fallback the direct push uses, so both paths order same-day
          // rows the same way.
          rowData[PLANNING_SHEET_COLUMNS.EVENT_START_TIME] ||
            rowData[PLANNING_SHEET_COLUMNS.PICK_UP_TIME] ||
            null
        )
      : null;

    if (
      placement?.insertBeforeRow != null &&
      (await this.insertRowAt(
        placement.insertBeforeRow,
        rowData,
        placement.formatFromRow,
        newSyncId
      ))
    ) {
      if (eventId && newSyncId) await storePlanningSheetSyncId(eventId, newSyncId);
      logger.info(
        `Applied new row to Planning Sheet for proposal ${proposal.id} at row ${placement.insertBeforeRow}`
      );
      return {
        success: true,
        message: `Row added at row ${placement.insertBeforeRow} (sorted by date)`,
      };
    }

    const newRowIndex = await this.appendRow(rowData, placement?.formatFromRow ?? null, newSyncId);
    if (eventId && newSyncId) await storePlanningSheetSyncId(eventId, newSyncId);
    logger.info(
      `Applied new row to Planning Sheet for proposal ${proposal.id} at row ${newRowIndex} (appended)`
    );
    return { success: true, message: 'Row added successfully' };
  }

  /**
   * Inserting a row pushes everything below it down by one, which leaves any
   * proposal still waiting to be applied pointing at the row above the one it
   * meant. Nudge those stored indexes along with the sheet.
   *
   * This only matters because new rows are inserted in date order — appending
   * to the bottom never moved an existing row.
   */
  private async shiftPendingProposalRows(insertedAt: number): Promise<void> {
    try {
      const shifted = await db
        .update(proposedSheetChanges)
        .set({
          targetRowIndex: sql`${proposedSheetChanges.targetRowIndex} + 1`,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(proposedSheetChanges.targetSheetId, this.spreadsheetId),
            inArray(
              sql`lower(trim(${proposedSheetChanges.targetSheetName}))`,
              planningTabNameVariants(this.worksheetName)
            ),
            inArray(proposedSheetChanges.status, ['pending', 'approved']),
            gte(proposedSheetChanges.targetRowIndex, insertedAt)
          )
        )
        .returning({ id: proposedSheetChanges.id });

      if (shifted.length > 0) {
        logger.info(
          `[PlanningSheet] Inserting at row ${insertedAt} moved ${shifted.length} pending proposal(s) down a row: ${shifted
            .map((s) => s.id)
            .join(', ')}`
        );
      }
    } catch (error) {
      // The row is already in the sheet at this point, so a bookkeeping failure
      // must not fail the apply — but it does need to be visible, because the
      // affected proposals now point one row too high.
      logger.error(
        `[PlanningSheet] Could not re-point pending proposals after inserting at row ${insertedAt}. Any pending cell update below that row now targets the wrong row.`,
        error
      );
    }
  }

  /**
   * Apply a cell update to the sheet
   */
  private async applyCellUpdate(proposal: any): Promise<{ success: boolean; message: string }> {
    if (!proposal.targetRowIndex || !proposal.fieldName) {
      return { success: false, message: 'Missing row index or field name' };
    }

    // Get column letter from field name
    const columnIndex = PLANNING_SHEET_COLUMNS[proposal.fieldName as keyof typeof PLANNING_SHEET_COLUMNS];
    if (columnIndex === undefined) {
      return { success: false, message: `Unknown field: ${proposal.fieldName}` };
    }
    if (SHEET_OWNED_COLUMNS.includes(columnIndex)) {
      return { success: false, message: `${proposal.fieldName} is maintained on the sheet; the app doesn't write it` };
    }

    // Find the column by its header (the logical index isn't the sheet position).
    const headerMap = await this.readHeaderMap();
    const sheetColumn = headerMap.columns.get(columnIndex);
    if (sheetColumn === undefined) {
      return { success: false, message: `The sheet has no column for ${proposal.fieldName}` };
    }
    const columnLetter = planningSheetColumnLetter(sheetColumn);
    const range = this.getSheetRange(`${columnLetter}${proposal.targetRowIndex}`);

    await this.sheets.spreadsheets.values.update({
      spreadsheetId: this.spreadsheetId,
      range,
      valueInputOption: 'USER_ENTERED',
      resource: { values: [[proposal.proposedValue]] },
    });

    logger.log(`Applied cell update to ${range} for proposal ${proposal.id}`);
    return { success: true, message: `Updated ${proposal.fieldName} at row ${proposal.targetRowIndex}` };
  }

  /**
   * Reject a proposal
   */
  async rejectProposal(
    proposalId: number,
    reviewedBy: string,
    notes?: string
  ): Promise<{ success: boolean; message: string }> {
    try {
      await db
        .update(proposedSheetChanges)
        .set({
          status: 'rejected',
          reviewedBy,
          reviewedAt: new Date(),
          reviewNotes: notes,
          updatedAt: new Date(),
        })
        .where(eq(proposedSheetChanges.id, proposalId));

      return { success: true, message: 'Proposal rejected' };
    } catch (error) {
      return {
        success: false,
        message: `Failed to reject: ${error instanceof Error ? error.message : 'Unknown error'}`
      };
    }
  }

  /**
   * The year this worksheet covers, taken from its name ("2026 Groups").
   * Date cells in the sheet often omit the year because the tab carries it.
   */
  /** The tab this service reads and writes. */
  getWorksheetName(): string {
    return this.worksheetName;
  }

  sheetYearHint(): number | undefined {
    const match = this.worksheetName.match(/(20\d{2})/);
    return match ? parseInt(match[1], 10) : undefined;
  }

  private parseSheetDate(dateStr: string): Date | null {
    return parsePlanningSheetDate(dateStr, this.sheetYearHint());
  }

  private parseTimeToMinutes(timeStr: string): number | null {
    return parsePlanningSheetTime(timeStr);
  }

  /**
   * Work out where a new row for this event belongs in the sheet.
   *
   * The outcome is logged at a level that survives production (the debug
   * `logger.log` used previously is compiled out when NODE_ENV=production, so
   * a wrong placement left no trace at all), and returned to the caller so the
   * push preview and result can say where the row went and why.
   */
  async findPlacement(
    eventDate: Date,
    eventTimeStr?: string | null,
    /** Rows already read by the caller, to avoid re-reading the sheet. */
    knownRows?: PlanningSheetRow[]
  ): Promise<SheetPlacement> {
    const sheetRows = knownRows ?? (await this.readPlanningSheet());
    const placement = computeSheetPlacement(sheetRows, eventDate, {
      eventTime: eventTimeStr,
      fallbackYear: this.sheetYearHint(),
    });

    const context = `[PlanningSheet] Placing event dated ${eventDate.toDateString()}${
      eventTimeStr ? ` at ${eventTimeStr}` : ''
    } among ${placement.totalRows} rows (${placement.datedRows} dated): ${placement.note}`;

    if (placement.insertBeforeRow === null) {
      logger.warn(context);
    } else {
      logger.info(context);
    }

    // Logged separately rather than in the note, which is shown to whoever is
    // pushing. Repeated column headings and "TBD" dates are normal here, so
    // they are noise in the UI but still worth keeping for diagnostics.
    if (placement.unreadableDates.length > 0) {
      logger.info(
        `[PlanningSheet] ${placement.unreadableDates.length} date cell(s) could not be read: ${placement.unreadableDates
          .map((u) => `row ${u.rowIndex} "${u.value}"`)
          .join(', ')}`
      );
    }

    if (placement.outOfOrderRows.length > 0) {
      logger.warn(
        `[PlanningSheet] ${placement.outOfOrderRows.length} row(s) are dated on the wrong side of row ${placement.insertBeforeRow ?? 'the end'}: ${placement.outOfOrderRows
          .map((o) => `row ${o.rowIndex} "${o.date}"`)
          .join(', ')}`
      );
    }

    return placement;
  }

  /**
   * The date and time an event should be sorted by in the sheet. The date is
   * normalized to midnight so it compares against the sheet's date-only cells.
   */
  private placementInputsFor(event: { scheduledEventDate?: Date | null; desiredEventDate?: Date | null; eventStartTime?: string | null; pickupTime?: string | null; pickupDateTime?: string | null }): { date: Date; time: string | null } {
    const eventDate = getEffectiveEventDate(event);
    const raw = eventDate ? new Date(eventDate) : new Date();
    return {
      date: new Date(raw.getFullYear(), raw.getMonth(), raw.getDate()),
      // pickupTime first, since that is what gets written to the sheet's pickup
      // column and therefore what same-day rows are compared against.
      time: event.eventStartTime || event.pickupTime || event.pickupDateTime || null,
    };
  }

  /**
   * Where a push would place this event, without writing anything. Used by the
   * push preview so the team can see the target row before committing.
   */
  async previewPlacement(
    eventId: number,
    knownRows?: PlanningSheetRow[]
  ): Promise<SheetPlacement | null> {
    await this.ensureInitialized();

    const [event] = await db
      .select()
      .from(eventRequests)
      .where(eq(eventRequests.id, eventId))
      .limit(1);
    if (!event) return null;

    const { date, time } = this.placementInputsFor(event);
    return this.findPlacement(date, time, knownRows);
  }

  /**
   * Get the worksheet/sheet ID (gid) for the current worksheet name
   */
  private async getWorksheetId(): Promise<number | null> {
    try {
      const response = await this.sheets.spreadsheets.get({
        spreadsheetId: this.spreadsheetId,
      });

      const sheets = response.data.sheets || [];
      for (const sheet of sheets) {
        if (sheet.properties?.title === this.worksheetName) {
          return sheet.properties.sheetId ?? null;
        }
      }
      return null;
    } catch (error) {
      logger.error('[PlanningSheet] Error getting worksheet ID:', error);
      return null;
    }
  }

  /**
   * Append a row after the last row of the sheet. Returns the row number it
   * landed on, when the API reports one.
   */
  private async appendRow(
    rowData: string[],
    formatFromRow?: number | null,
    syncId?: string | null
  ): Promise<number | undefined> {
    const headerMap = await this.readHeaderMap();
    const sheetRow = newSheetRow(rowData, headerMap, syncId);
    const response = await this.sheets.spreadsheets.values.append({
      spreadsheetId: this.spreadsheetId,
      range: this.getSheetRange(`A:${planningSheetColumnLetter(sheetRow.length - 1)}`),
      valueInputOption: 'USER_ENTERED',
      insertDataOption: 'INSERT_ROWS',
      resource: { values: [sheetRow] },
    });

    const updatedRange = response.data.updates?.updatedRange || '';
    const rowMatch = updatedRange.match(/(\d+)$/);
    const newRowIndex = rowMatch ? parseInt(rowMatch[1], 10) : undefined;

    // The bottom of the sheet can be a trailing week header with no events
    // under it yet, and an appended row takes on whatever formatting is already
    // there. Give it an event row's look instead.
    //
    // Best-effort on purpose: the row is already committed by the append above,
    // so a transient failure here must not be reported as a failed push. That
    // would leave the event unmarked in the app — inviting a duplicate row on
    // retry — or strand an approved proposal as 'failed' after it had applied.
    // Wrong formatting on one row is a far smaller problem than either.
    if (newRowIndex && formatFromRow && formatFromRow !== newRowIndex) {
      try {
        await this.copyRowFormat(formatFromRow, newRowIndex, headerMap.width);
      } catch (error) {
        logger.warn(
          `[PlanningSheet] Row ${newRowIndex} was appended but could not be given event-row formatting from row ${formatFromRow}. The row is in the sheet and may need restyling by hand.`,
          error
        );
      }
    }

    return newRowIndex;
  }

  /** Copy one row's formatting onto another, leaving its values alone. */
  private async copyRowFormat(sourceRow: number, destinationRow: number, width: number): Promise<void> {
    const sheetId = await this.getWorksheetId();
    if (sheetId === null) return;

    await this.sheets.spreadsheets.batchUpdate({
      spreadsheetId: this.spreadsheetId,
      resource: {
        requests: [
          {
            copyPaste: {
              source: {
                sheetId,
                startRowIndex: sourceRow - 1,
                endRowIndex: sourceRow,
                startColumnIndex: 0,
                endColumnIndex: width,
              },
              destination: {
                sheetId,
                startRowIndex: destinationRow - 1,
                endRowIndex: destinationRow,
                startColumnIndex: 0,
                endColumnIndex: width,
              },
              pasteType: 'PASTE_FORMAT',
            },
          },
        ],
      },
    });
  }

  /**
   * Insert a blank row at `rowIndex` (pushing everything below it down) and
   * write the row data into it. Returns false when the worksheet can't be
   * identified, in which case nothing was written.
   */
  private async insertRowAt(
    rowIndex: number,
    rowData: string[],
    formatFromRow?: number | null,
    syncId?: string | null
  ): Promise<boolean> {
    const sheetId = await this.getWorksheetId();
    if (sheetId === null) return false;
    // Read before inserting, so a header problem stops this before the sheet changes.
    const headerMap = await this.readHeaderMap();

    const requests: any[] = [
      {
        insertDimension: {
          range: {
            sheetId,
            dimension: 'ROWS',
            startIndex: rowIndex - 1, // 0-indexed
            endIndex: rowIndex, // Insert 1 row
          },
          // Of the two neighbours Google can inherit from, the row above is the
          // better guess. Either can be a week header though, so the formatting
          // is set explicitly below.
          inheritFromBefore: rowIndex > 1,
        },
      },
    ];

    // Give the new row the look of a real event row. Inheriting from a
    // neighbour is not enough: a new row often lands directly above or below a
    // "week of" header — the last event of a week sits above the next header,
    // the first event of a week sits below its own — and would otherwise take
    // on that header's formatting.
    if (formatFromRow) {
      // Anything at or below the insertion point has just shifted down one.
      const source = formatFromRow >= rowIndex ? formatFromRow + 1 : formatFromRow;
      requests.push({
        copyPaste: {
          source: {
            sheetId,
            startRowIndex: source - 1,
            endRowIndex: source,
            startColumnIndex: 0,
            endColumnIndex: headerMap.width,
          },
          destination: {
            sheetId,
            startRowIndex: rowIndex - 1,
            endRowIndex: rowIndex,
            startColumnIndex: 0,
            endColumnIndex: headerMap.width,
          },
          pasteType: 'PASTE_FORMAT',
        },
      });
    }

    await this.sheets.spreadsheets.batchUpdate({
      spreadsheetId: this.spreadsheetId,
      resource: { requests },
    });

    // Place each value under its header; sheet-owned columns stay blank.
    const sheetRow = newSheetRow(rowData, headerMap, syncId);
    await this.sheets.spreadsheets.values.update({
      spreadsheetId: this.spreadsheetId,
      range: this.getSheetRange(`A${rowIndex}:${planningSheetColumnLetter(sheetRow.length - 1)}${rowIndex}`),
      valueInputOption: 'USER_ENTERED',
      resource: { values: [sheetRow] },
    });

    // Everything below just moved down a row, including whatever rows pending
    // proposals are pointing at.
    await this.shiftPendingProposalRows(rowIndex);

    return true;
  }

  /**
   * Convert a PlanningSheetRow object back to a raw string array sized to match
   * PLANNING_SHEET_COLUMNS. Used for per-column merge comparisons.
   * Indices are read from PLANNING_SHEET_COLUMNS so a future column insertion
   * only requires updating the column map.
   */
  planningSheetRowToRawArray(row: PlanningSheetRow): string[] {
    const C = PLANNING_SHEET_COLUMNS;
    const size = Math.max(...Object.values(C)) + 1;
    const raw = new Array(size).fill('');
    raw[C.DATE] = row.date;
    raw[C.DAY_OF_WEEK] = row.dayOfWeek;
    raw[C.GROUP_NAME] = row.groupName;
    raw[C.EVENT_START_TIME] = row.eventStartTime;
    raw[C.EVENT_END_TIME] = row.eventEndTime;
    raw[C.PICK_UP_TIME] = row.pickUpTime;
    raw[C.PICK_UP_NEXT_DAY] = row.pickUpNextDay;
    raw[C.ALL_DETAILS] = row.allDetails;
    raw[C.VAN_BOOKED] = row.vanBooked;
    raw[C.VAN_NEEDED_FOR] = row.vanNeededFor;
    raw[C.STAFFING] = row.staffing;
    raw[C.ESTIMATE_SANDWICHES] = row.estimateSandwiches;
    raw[C.DELI_OR_PBJ] = row.deliOrPbj;
    raw[C.FINAL_SANDWICHES] = row.finalSandwiches;
    raw[C.TOTAL_IN_APP] = row.totalInApp;
    raw[C.FOLLOW_UP_EMAIL_SENT] = row.followUpEmailSent;
    raw[C.SENT_TOOLKIT] = row.sentToolkit;
    raw[C.CONTACT_NAME] = row.contactName;
    raw[C.EMAIL] = row.email;
    raw[C.PHONE] = row.phone;
    raw[C.TSP_CONTACT] = row.tspContact;
    raw[C.ADDRESS] = row.address;
    raw[C.RECIPIENT_HOST] = row.recipientHost;
    raw[C.AFTER_EVENT_NOTES] = row.afterEventNotes;
    raw[C.CANCELLED] = row.cancelled;
    raw[C.NOTES] = row.notes;
    raw[C.SYNC_ID] = row.syncId;
    raw[C.UNLABELED_AB] = row.unlabeledAB;
    raw[C.TSP_SHOPPING] = row.tspShopping ?? '';
    return raw;
  }

  /**
   * Push an event directly to the Planning Sheet (no proposal workflow)
   * This is a direct write - user sees preview first, then pushes immediately
   * New rows are inserted in chronological order based on event date.
   *
   * When mergeDecisions is provided, applies per-column merge strategy:
   * - 'use_app': use the app's value (default)
   * - 'keep_sheet': keep the existing sheet value
   * - 'append': combine as "sheet value | app value"
   */
  /**
   * The event's row on a DIFFERENT year tab, found by its stored row ID.
   * An event pushed to "2026 Groups" and then rescheduled into 2027 is routed
   * to "2027 Groups", where its row isn't; adding a new row there would
   * leave the old one behind with the old date. Callers refuse instead and ask
   * the planner to move or delete the old row by hand.
   */
  async findRowOnOtherTab(
    eventId: number
  ): Promise<{ worksheetName: string; rowIndex: number } | null> {
    const [event] = await db
      .select({ syncId: eventRequests.planningSheetSyncId })
      .from(eventRequests)
      .where(eq(eventRequests.id, eventId))
      .limit(1);
    const id = normalizeSyncId(event?.syncId);
    if (!id) return null;
    const here = this.worksheetName.trim().toLowerCase();
    for (const tab of knownPlanningWorksheets()) {
      if (tab.trim().toLowerCase() === here) continue;
      try {
        const rows = await new PlanningSheetSyncService(this.spreadsheetId, tab).readPlanningSheet();
        const row = rows.find((r) => normalizeSyncId(r.syncId) === id);
        if (row) return { worksheetName: tab, rowIndex: row.rowIndex };
      } catch (error) {
        logger.warn(`[PlanningSheet] Could not check the "${tab}" tab for event ${eventId}'s row:`, error);
      }
    }
    return null;
  }

  async pushEventDirectly(
    eventId: number,
    userId: string,
    mergeDecisions?: Record<string, 'use_app' | 'keep_sheet' | 'append'>
  ): Promise<{
    success: boolean;
    message: string;
    rowIndex?: number;
    isUpdate?: boolean;
    /** Why the row landed where it did — surfaced in the UI so a wrong placement is visible. */
    placementNote?: string;
  }> {
    try {
      await this.ensureInitialized();

      // Check if row already exists for this event (first, so the row data
      // can keep the planner's Details text around the app's attendee line)
      const existingRow = await this.findMatchingRow(eventId);

      // Get the row data for this event
      const rowData = await this.eventToSheetRow(
        eventId,
        existingRow ? this.planningSheetRowToRawArray(existingRow) : null,
      );
      if (!rowData) {
        return { success: false, message: 'Could not generate row data for this event' };
      }

      if (existingRow) {
        // Build the final row data, applying merge decisions if provided
        let finalRow: string[];

        if (mergeDecisions && Object.keys(mergeDecisions).length > 0) {
          const existingRaw = this.planningSheetRowToRawArray(existingRow);
          finalRow = [...rowData];

          // Iterate every mapped column (0..27, A..AB). A hard-coded count here
          // previously skipped the last column and silently ignored its decision.
          for (let i = 0; i < finalRow.length; i++) {
            const decision = mergeDecisions[String(i)];
            if (decision === 'keep_sheet') {
              finalRow[i] = existingRaw[i] ?? '';
            } else if (decision === 'append' && i === PLANNING_SHEET_COLUMNS.ALL_DETAILS) {
              // Details already keeps the planner's text and only swaps the
              // app's attendee line; appending the whole cell would repeat it.
              finalRow[i] = rowData[i];
            } else if (decision === 'append') {
              const existingVal = (existingRaw[i] || '').trim();
              const appVal = (rowData[i] || '').trim();
              if (existingVal && appVal && existingVal !== appVal) {
                finalRow[i] = `${existingVal} | ${appVal}`;
              } else if (existingVal) {
                finalRow[i] = existingVal;
              }
              // If only app value exists, finalRow[i] already has it
            }
            // 'use_app' or no decision = keep finalRow[i] as rowData[i] (default)
          }

          logger.log(`[PlanningSheet] Applied merge decisions for ${Object.keys(mergeDecisions).length} columns`);
        } else {
          // No merge decisions = full overwrite (backward compatible)
          finalRow = [...rowData];
        }

        // Write only the app's own cells, found by header, and only those
        // that changed. Every other cell (sheet-owned columns, formulas,
        // anything the planner added) is never touched.
        const headerMap = await this.readHeaderMap();
        const writes = appCellWrites(finalRow, headerMap, existingRow.rawCells);
        if (writes.length > 0) {
          await this.sheets.spreadsheets.values.batchUpdate({
            spreadsheetId: this.spreadsheetId,
            resource: {
              valueInputOption: 'USER_ENTERED',
              data: writes.map((w) => ({
                range: this.getSheetRange(`${planningSheetColumnLetter(w.column)}${existingRow.rowIndex}`),
                values: [[w.value]],
              })),
            },
          });
        }

        await this.linkRowToEvent(eventId, existingRow, headerMap);

        logger.log(`[PlanningSheet] User ${userId} updated row ${existingRow.rowIndex} for event ${eventId}`);
        return {
          success: true,
          message: `Updated row ${existingRow.rowIndex} in Planning Sheet`,
          rowIndex: existingRow.rowIndex,
          isUpdate: true
        };
      } else {
        // Its row may be on another year's tab (rescheduled across years).
        // Don't add a second row: the planner moves or deletes the old one.
        const elsewhere = await this.findRowOnOtherTab(eventId);
        if (elsewhere) {
          return { success: false, message: rowOnOtherTabMessage(elsewhere, this.worksheetName) };
        }

        // Get event date for insertion point calculation
        const event = await db
          .select()
          .from(eventRequests)
          .where(eq(eventRequests.id, eventId))
          .limit(1);

        if (!event || event.length === 0) {
          return { success: false, message: 'Event not found' };
        }

        // Find the correct insertion point based on date and time
        const { date: eventDateObj, time: eventTime } = this.placementInputsFor(event[0]);
        const placement = await this.findPlacement(eventDateObj, eventTime);
        const insertBeforeRow = placement.insertBeforeRow;
        let placementNote = placement.note;
        // The app picks a new row's ID, so it's linked from the start.
        const newSyncId = await this.newRowSyncId();

        if (insertBeforeRow !== null) {
          const inserted = await this.insertRowAt(
            insertBeforeRow,
            rowData,
            placement.formatFromRow,
            newSyncId
          );

          if (!inserted) {
            placementNote = `Appended to the end: the worksheet "${this.worksheetName}" could not be identified, so the row could not be inserted at row ${insertBeforeRow} where it belongs.`;
            logger.warn(`[PlanningSheet] ${placementNote}`);
          } else {
            if (newSyncId) await storePlanningSheetSyncId(eventId, newSyncId);
            logger.info(`[PlanningSheet] User ${userId} inserted new row at position ${insertBeforeRow} for event ${eventId} (chronological order)`);
            return {
              success: true,
              message: `Inserted new row at position ${insertBeforeRow} in Planning Sheet (sorted by date)`,
              rowIndex: insertBeforeRow,
              isUpdate: false,
              placementNote,
            };
          }
        }

        // Fallback: Append to end if no insertion point found or worksheet ID unavailable
        const newRowIndex = await this.appendRow(rowData, placement.formatFromRow, newSyncId);
        if (newSyncId) await storePlanningSheetSyncId(eventId, newSyncId);

        logger.info(`[PlanningSheet] User ${userId} appended new row ${newRowIndex} for event ${eventId}. ${placementNote}`);
        return {
          success: true,
          message: `Added new row ${newRowIndex || ''} to Planning Sheet`,
          rowIndex: newRowIndex,
          isUpdate: false,
          placementNote,
        };
      }
    } catch (error) {
      logger.error(`[PlanningSheet] Error pushing event ${eventId}:`, error);
      return {
        success: false,
        message: `Failed to push to sheet: ${error instanceof Error ? error.message : 'Unknown error'}`
      };
    }
  }

  /**
   * Find a row in the Planning Sheet that matches an event
   * Used to determine if we should create a new row or update existing
   */
  async findMatchingRow(
    eventId: number,
    knownRows?: PlanningSheetRow[]
  ): Promise<PlanningSheetRow | null> {
    const event = await db
      .select()
      .from(eventRequests)
      .where(eq(eventRequests.id, eventId))
      .limit(1);

    if (!event || event.length === 0) {
      return null;
    }

    const e = event[0];
    const sheetRows = knownRows ?? (await this.readPlanningSheet());

    // Try to match by organization name + date
    const eventDate = getEffectiveEventDate(e);
    const eventDateObj = eventDate ? new Date(eventDate) : null;
    // Format with 2-digit year to match what eventToSheetRow writes (M/D/YY)
    const eventDateStr2Digit = eventDateObj ? eventDateObj.toLocaleDateString('en-US', {
      month: 'numeric',
      day: 'numeric',
      year: '2-digit'
    }) : '';
    // Also format with 4-digit year as fallback (M/D/YYYY)
    const eventDateStr4Digit = eventDateObj ? eventDateObj.toLocaleDateString('en-US', {
      month: 'numeric',
      day: 'numeric',
      year: 'numeric'
    }) : '';

    // Match by group name + date. The name is the organization alone, else
    // the organization and department together ("Emory University Biology
    // Dept", punctuation ignored). Match the date in either format (2-digit or
    // 4-digit year), with a parsed-date fallback.
    const matchesOrgAndDate = (row: PlanningSheetRow): boolean => {
      const orgMatch = sheetGroupNameMatchesEvent(row.groupName, e);
      if (!orgMatch) return false;
      if (row.date === eventDateStr2Digit || row.date === eventDateStr4Digit) {
        return true;
      }
      if (eventDateObj) {
        const rowDate = this.parseSheetDate(row.date);
        if (
          rowDate &&
          rowDate.getFullYear() === eventDateObj.getFullYear() &&
          rowDate.getMonth() === eventDateObj.getMonth() &&
          rowDate.getDate() === eventDateObj.getDate()
        ) {
          return true;
        }
      }
      return false;
    };

    // Normally exactly one row matches an org on a given date. But a group can
    // (in principle) have more than one event on the same day. If we blindly
    // returned the first match, pushEventDirectly would overwrite that first
    // event's row with the second event's data. So only treat it as "the same
    // event" when the match is unambiguous: by start time (the sheet is also
    // ordered by time within a date), else null so the caller inserts a NEW
    // row instead of overwriting the wrong event.
    const eventStartMinutes = this.parseTimeToMinutes(String(e.eventStartTime || ''));
    const disambiguate = (rows: PlanningSheetRow[]): PlanningSheetRow | null => {
      if (eventStartMinutes === null) return null;
      const timeMatches = rows.filter(
        (row) => this.parseTimeToMinutes(row.eventStartTime) === eventStartMinutes
      );
      return timeMatches.length === 1 ? timeMatches[0] : null;
    };

    // The row's ID comes first: it holds when the name or date has changed.
    // A name + date match never takes a row another event is linked to.
    const candidateIds = sheetRows
      .filter(matchesOrgAndDate)
      .map((r) => normalizeSyncId(r.syncId))
      .filter((id): id is string => !!id);
    const claimedByOthers = new Set<string>();
    if (candidateIds.length > 0) {
      const holders = await db
        .select({ syncId: eventRequests.planningSheetSyncId })
        .from(eventRequests)
        .where(
          and(
            inArray(eventRequests.planningSheetSyncId, candidateIds),
            ne(eventRequests.id, eventId),
            isNull(eventRequests.deletedAt)
          )
        );
      for (const h of holders) if (h.syncId) claimedByOthers.add(h.syncId);
    }

    return pickPlanningRowForEvent({
      rows: sheetRows,
      storedSyncId: e.planningSheetSyncId,
      nameDateMatches: matchesOrgAndDate,
      disambiguate,
      claimedByOthers,
    }).row;
  }

  /** A new row ID when the sheet has a sync_id column, else null. */
  private async newRowSyncId(): Promise<string | null> {
    const headerMap = await this.readHeaderMap();
    return headerMap.columns.has(SYNC_ID_LOGICAL_COLUMN) ? randomUUID() : null;
  }

  /**
   * Make sure the event and the row it was just matched to share a row ID:
   * adopt the row's ID, or, when the row has none, write a new one into its
   * (blank) sync_id cell. An existing ID on the sheet is never overwritten.
   * Best-effort: the push itself already succeeded.
   */
  private async linkRowToEvent(
    eventId: number,
    row: PlanningSheetRow,
    headerMap: PlanningHeaderMap
  ): Promise<void> {
    try {
      const [event] = await db
        .select({ planningSheetSyncId: eventRequests.planningSheetSyncId })
        .from(eventRequests)
        .where(eq(eventRequests.id, eventId))
        .limit(1);
      if (!event) return;
      const action = syncIdAction(row.syncId, event.planningSheetSyncId);
      if (action.kind === 'adopt') {
        await storePlanningSheetSyncId(eventId, action.id);
        return;
      }
      if (action.kind !== 'stamp') return;
      const col = headerMap.columns.get(SYNC_ID_LOGICAL_COLUMN);
      // Only a blank cell: anything typed there belongs to the sheet.
      if (col === undefined || String(row.syncId ?? '').trim() !== '') return;
      const id = randomUUID();
      await this.sheets.spreadsheets.values.update({
        spreadsheetId: this.spreadsheetId,
        range: this.getSheetRange(`${planningSheetColumnLetter(col)}${row.rowIndex}`),
        valueInputOption: 'RAW',
        resource: { values: [[id]] },
      });
      await storePlanningSheetSyncId(eventId, id);
    } catch (error) {
      logger.warn(`[PlanningSheet] Could not link row ${row.rowIndex} to event ${eventId} by row ID:`, error);
    }
  }
}

/**
 * Which tab of the planning sheet each event year goes on. Each year has its
 * own tab, and while one year is winding down and the next is being planned,
 * both are live: an event dated in 2026 belongs on "2026 Groups", one in 2027
 * on "2027 Groups". Add a line here when a new year's tab is created.
 */
export const PLANNING_SHEET_TAB_BY_YEAR: Readonly<Record<number, string>> = {
  2026: '2026 Groups',
  2027: '2027 Groups',
};

/**
 * The tab used when an event's year has no tab of its own (or it has no date
 * yet), and for sheet-wide reads such as the import. Overridable with
 * PLANNING_SHEET_WORKSHEET_NAME.
 */
export function defaultPlanningWorksheetName(): string {
  return currentPlanningTabName(process.env.PLANNING_SHEET_WORKSHEET_NAME || '2027 Groups');
}

/** The tab for an event dated in `year` (see PLANNING_SHEET_TAB_BY_YEAR). */
export function planningWorksheetForYear(year: number | null | undefined): string {
  if (year != null && PLANNING_SHEET_TAB_BY_YEAR[year]) return PLANNING_SHEET_TAB_BY_YEAR[year];
  return defaultPlanningWorksheetName();
}

/**
 * The tab for an event, by its effective date (scheduled, else desired).
 * Date-only columns arrive as midnight UTC, so the UTC year is the event's year.
 */
export function planningWorksheetForEvent(event: {
  scheduledEventDate?: Date | null;
  desiredEventDate?: Date | null;
}): string {
  const date = getEffectiveEventDate(event);
  const year = date && !Number.isNaN(date.getTime()) ? date.getUTCFullYear() : null;
  return planningWorksheetForYear(year);
}

/**
 * Get the Planning Sheet service for one tab. With no tab named, it uses the
 * default tab (PLANNING_SHEET_WORKSHEET_NAME, else "2027 Groups").
 * Anything that writes one event's row should use
 * getPlanningSheetServiceForEvent so the row lands on its year's tab.
 */
export function getPlanningSheetService(worksheetName?: string): PlanningSheetSyncService | null {
  const sheetId = process.env.PLANNING_SHEET_ID;
  if (!sheetId) {
    logger.warn('PLANNING_SHEET_ID not configured');
    return null;
  }

  if (!process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL || !process.env.GOOGLE_PRIVATE_KEY) {
    logger.warn('Google Sheets credentials not configured');
    return null;
  }

  return new PlanningSheetSyncService(sheetId, worksheetName || defaultPlanningWorksheetName());
}

/**
 * The Planning Sheet service for the tab this event's year lives on.
 * Falls back to the default tab when the event can't be found (the caller's
 * own lookup then reports it as not found).
 */
export async function getPlanningSheetServiceForEvent(
  eventId: number
): Promise<PlanningSheetSyncService | null> {
  const [event] = await db
    .select({
      scheduledEventDate: eventRequests.scheduledEventDate,
      desiredEventDate: eventRequests.desiredEventDate,
    })
    .from(eventRequests)
    .where(eq(eventRequests.id, eventId))
    .limit(1);
  return getPlanningSheetService(event ? planningWorksheetForEvent(event) : undefined);
}

/** Why a push was refused: the event's row is on another year's tab. */
export function rowOnOtherTabMessage(
  found: { worksheetName: string; rowIndex: number },
  targetTab: string
): string {
  return `This event is already on the "${found.worksheetName}" tab (row ${found.rowIndex}), but its date now puts it on "${targetTab}". Move or delete that row in the sheet first, then push again.`;
}

/** Every tab the app writes to: each year's tab plus the default. */
export function knownPlanningWorksheets(): string[] {
  return [...new Set([...Object.values(PLANNING_SHEET_TAB_BY_YEAR), defaultPlanningWorksheetName()])];
}

/**
 * The Planning Sheet service for the tab a proposal was made for, so a 2026
 * event's proposal is applied to "2026 Groups" even though the default tab is
 * 2027's. A proposal saved for a tab the app no longer writes to (e.g. the old
 * "Schedule" default) gets the default tab, and applyApprovedProposal then
 * refuses it as made for another tab rather than writing to a stale tab.
 */
export async function getPlanningSheetServiceForProposal(
  proposalId: number
): Promise<PlanningSheetSyncService | null> {
  const [proposal] = await db
    .select({ targetSheetName: proposedSheetChanges.targetSheetName })
    .from(proposedSheetChanges)
    .where(eq(proposedSheetChanges.id, proposalId))
    .limit(1);
  const saved = currentPlanningTabName(proposal?.targetSheetName ?? '').toLowerCase();
  const tab = knownPlanningWorksheets().find((t) => t.trim().toLowerCase() === saved);
  return getPlanningSheetService(tab);
}
