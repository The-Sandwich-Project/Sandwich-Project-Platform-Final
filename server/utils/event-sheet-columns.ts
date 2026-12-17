/**
 * Finds which column of the Event Requests Google Sheet holds which field, by
 * header name. Used by server/google-sheets-event-requests-sync.ts.
 *
 * Before this module the sync fell back to FIXED column positions (A = submitted
 * on, B = name, C = email, ...) whenever fewer than 5 headers were recognized.
 * The order was a guess ("typical positions - you may need to adjust"), so a
 * renamed or reordered header row would import every new row with names in the
 * email field, dates in the message, and so on, and the bad rows would never be
 * corrected (existing rows are never overwritten). Now that case stops the
 * sync with an error naming the headers it saw, and nothing is imported until
 * the headers are fixed or the aliases below are updated.
 */

export const EVENT_SHEET_COLUMN_ALIASES = {
  externalId: ['external_id', 'external id', 'id', 'unique_id', 'unique id', 'record_id', 'record id'],
  submittedOn: ['submitted on', 'timestamp', 'submission date', 'date submitted', 'created'],
  name: ['name', 'full name', 'contact name', 'your name'],
  firstName: ['first name', 'fname', 'first'],
  lastName: ['last name', 'lname', 'last'],
  email: ['your email', 'email', 'email address', 'e-mail', 'contact email'],
  organizationName: [
    'grouporganization name  department', 'grouporganization name', 'group/organization name',
    'group organization name', 'grouporganization', 'organization', 'group', 'organization name', 'company',
    'org name', 'group / organization name', 'group/organization', 'org',
  ],
  department: [
    'department/team if applicable', 'department/team', 'department team', 'departmentteam', 'department',
    'team', 'dept', 'division', 'department / team',
  ],
  eventLocation: [
    'event location', 'location', 'event site', 'venue', 'sandwich location',
    'where will the event take place?', 'event address',
  ],
  phone: ['phone number', 'phone', 'contact phone', 'telephone', 'mobile', 'cell phone'],
  desiredEventDate: [
    'proposed event date', 'desired event date', 'event date', 'date requested', 'preferred date',
    'requested date', 'preferred event date', 'date of event', 'event date requested', 'desired date',
    'sandwich event date', 'host event date',
  ],
  previouslyHosted: [
    'has your organization done an event with us before',
    'has your organization done an event with us before?', 'previously hosted', 'previous event',
    'hosted before', 'past event',
  ],
  message: ['message', 'additional details', 'details', 'description', 'comments', 'notes', 'additional information'],
  status: ['status', 'current status', 'state', 'event status'],
} as const;

export type EventSheetField = keyof typeof EVENT_SHEET_COLUMN_ALIASES;
/** Column index per field; -1 when the sheet has no such header. */
export type EventSheetColumnMapping = Record<EventSheetField, number>;

/** Fewer recognized headers than this means the header row isn't the one we know. */
export const MIN_RECOGNIZED_COLUMNS = 5;

/**
 * Data rows to read: from row 2 to the last row with data. The range used to
 * end at row 1000, so rows after 1000 would silently never be imported.
 */
export function eventSheetDataRange(worksheetName: string): string {
  return `${worksheetName}!A2:AZ`;
}

export class SheetHeaderError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SheetHeaderError';
  }
}

export function mapEventSheetColumns(headers: unknown[]): EventSheetColumnMapping {
  const headerIndex = new Map<string, number>();
  headers.forEach((header, index) => {
    if (typeof header === 'string' && header.trim()) {
      const key = header.trim().toLowerCase();
      // If two columns share a header the later one wins (unchanged behavior).
      headerIndex.set(key, index);
    }
  });

  const mapping = {} as EventSheetColumnMapping;
  for (const field of Object.keys(EVENT_SHEET_COLUMN_ALIASES) as EventSheetField[]) {
    mapping[field] = -1;
    for (const alias of EVENT_SHEET_COLUMN_ALIASES[field]) {
      const index = headerIndex.get(alias.toLowerCase());
      if (index !== undefined) {
        mapping[field] = index;
        break;
      }
    }
  }
  return mapping;
}

/**
 * Throws SheetHeaderError when the header row can't be trusted, instead of
 * guessing positions. The sync reports it as a failed run.
 */
export function assertRecognizedHeaders(mapping: EventSheetColumnMapping, headers: unknown[]): void {
  const recognized = Object.values(mapping).filter((index) => index >= 0).length;
  if (recognized < MIN_RECOGNIZED_COLUMNS) {
    const seen = headers.filter((h) => typeof h === 'string' && h.trim()).map((h) => `"${String(h).trim()}"`);
    throw new SheetHeaderError(
      `Event Requests sheet: only ${recognized} of the expected column headers were recognized ` +
        `(need at least ${MIN_RECOGNIZED_COLUMNS}), so nothing was imported. ` +
        `Headers in row 1: ${seen.length ? seen.join(', ') : '(none)'}. ` +
        'Fix the header row, or add the new header names to EVENT_SHEET_COLUMN_ALIASES in server/utils/event-sheet-columns.ts.',
    );
  }
}

/** What the sheet reader puts in a row's contact name when the cell is blank. */
export const UNKNOWN_CONTACT_PLACEHOLDER = 'Unknown Contact';

/**
 * A sheet row with no organization, no email and no contact name can't become
 * a usable event request (nobody to contact, nothing to show). Such rows used
 * to be inserted as blank events; now they're skipped and counted.
 */
export function isImportableSheetRow(row: {
  organizationName?: string | null;
  email?: string | null;
  contactName?: string | null;
}): boolean {
  const filled = (v: string | null | undefined) => typeof v === 'string' && v.trim() !== '';
  // The reader fills a blank name with a placeholder; that isn't a real name.
  const realName = row.contactName?.trim() === UNKNOWN_CONTACT_PLACEHOLDER ? '' : row.contactName;
  return filled(row.organizationName) || filled(row.email) || filled(realName);
}

/** The summary line a sync run reports, including rows it skipped or couldn't save. */
export function describeSheetSyncResult(counts: {
  created: number;
  existing: number;
  unusable: number;
  failed: number;
}): string {
  let message = `Successfully synced from Google Sheets: ${counts.created} created, ${counts.existing} skipped (existing)`;
  if (counts.unusable > 0) {
    message += `, ${counts.unusable} skipped (no organization, email or name)`;
  }
  if (counts.failed > 0) {
    message += `, ${counts.failed} FAILED to save (see the server log; they will be retried next sync)`;
  }
  return message;
}
