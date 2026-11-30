export interface ServiceEntry {
  date: string;
  hours: string;
  description: string;
}

export type ServiceEntryField = keyof ServiceEntry;

/** Hours as a number, or null when blank / not a valid non-negative number. */
export function parseHours(value: string): number | null {
  if (value.trim() === '') return null;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

/** Fields a row still needs before it can go on the form. Empty array = complete. */
export function missingFields(entry: ServiceEntry): ServiceEntryField[] {
  const missing: ServiceEntryField[] = [];
  if (!entry.date) missing.push('date');
  if (parseHours(entry.hours) === null) missing.push('hours');
  if (!entry.description.trim()) missing.push('description');
  return missing;
}

export function isBlankEntry(entry: ServiceEntry): boolean {
  return !entry.date && !entry.hours.trim() && !entry.description.trim();
}

export function isCompleteEntry(entry: ServiceEntry): boolean {
  return missingFields(entry).length === 0;
}

/** Started but not finished: some field filled, some still missing. */
export function isIncompleteEntry(entry: ServiceEntry): boolean {
  return !isBlankEntry(entry) && !isCompleteEntry(entry);
}

/**
 * Sum of every row that has valid hours, drafts included, so the running
 * total reflects what's been typed rather than staying at 0 until each row
 * also has a description.
 */
export function totalHours(entries: ServiceEntry[]): number {
  return entries.reduce((sum, e) => sum + (parseHours(e.hours) ?? 0), 0);
}
