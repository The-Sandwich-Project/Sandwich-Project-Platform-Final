/**
 * Helpers for the Event Impact Reports page: report date ranges, test-row
 * detection and address → city. Pairing events with collection-log entries
 * lives in shared/event-impact-pairing.ts (shared with the server reports).
 *
 * Kept free of React so it can be unit tested.
 */
import {
  addDaysToDateKey,
  dateKeyToLocalDate,
  getPresetDateRange,
  getTodayString,
} from '@shared/date-utils';

// ---------------------------------------------------------------------------
// Date ranges
// ---------------------------------------------------------------------------

/**
 * Start and end (inclusive, local time) of a time preset. Weeks run Sunday to
 * Saturday (APP_WEEK_STARTS_ON). The calendar math lives in
 * getPresetDateRange (shared/date-utils.ts); this only turns its YYYY-MM-DD
 * keys into local start/end-of-day Dates for filtering. `now` is read as a
 * New York calendar day, so a browser in another timezone gets the same range.
 * Unknown presets (e.g. 'custom') fall back to the last month up to today.
 */
export function getImpactDateRange(preset: string, now: Date = new Date()): { start: Date; end: Date } {
  const today = getTodayString(now);
  const range =
    getPresetDateRange(preset, today) ?? { start: addDaysToDateKey(today, -30), end: today };
  return { start: dateKeyToLocalDate(range.start), end: dateKeyToLocalDate(range.end, true) };
}

// ---------------------------------------------------------------------------
// Test / placeholder rows
// ---------------------------------------------------------------------------

/**
 * Test or placeholder rows ("Test", "Test Event", "asdf", "TBD", "Placeholder Org").
 * Deliberately narrow: the whole name is a placeholder word, or it starts with
 * one ("Test Workday"). "Contest Hall", "Testament Church" and
 * "Any Lab Test Now" are kept.
 */
export function isPlaceholderOrgName(name: string | null | undefined): boolean {
  if (!name) return false;
  const n = name.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  if (!n) return false;
  if (/^(test|testing|sample|demo|placeholder|dummy|fake|asdf\w*|qwerty|tbd|tba|n a|na|none|null|undefined|x+|abc|foo|bar)$/.test(n)) {
    return true;
  }
  return /^(test|testing|dummy|placeholder)(\s|$)/.test(n);
}

// ---------------------------------------------------------------------------
// Addresses → region
// ---------------------------------------------------------------------------

const STATE_ZIP = /\b([A-Z]{2}|georgia)\b\.?\s*(\d{5}(-\d{4})?)?\s*$/i;
const ZIP_ONLY = /^\d{5}(-\d{4})?$/;
const COUNTRY = /^(usa|us|united states( of america)?)$/i;
const STREETISH = /^\d|\b(st|street|rd|road|ave|avenue|blvd|boulevard|dr|drive|ln|lane|way|pkwy|parkway|hwy|highway|ct|court|cir|circle|pl|place|suite|ste|ne|nw|se|sw)\b\.?$/i;

function titleCase(s: string): string {
  return s.toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase());
}

/**
 * City from a free-text address, or 'Unknown'. Handles
 * "123 Main St, Atlanta, GA 30301", "123 Main St, Atlanta GA 30301",
 * "Atlanta, GA" and "Decatur". Never returns a street line.
 */
export function extractRegion(address: string | null | undefined): string {
  if (!address) return 'Unknown';
  const parts = address
    .split(/[,\n]/)
    .map((p) => p.trim())
    .filter((p) => p && !COUNTRY.test(p) && !ZIP_ONLY.test(p));

  // Walk from the end: the city is the last part that isn't a state/zip or a street line.
  for (let i = parts.length - 1; i >= 0; i--) {
    let part = parts[i];
    const stateMatch = part.match(STATE_ZIP);
    if (stateMatch) {
      part = part.slice(0, stateMatch.index).trim();
      if (!part) continue; // the part was only "GA 30301"
    }
    part = part.replace(/\d+/g, '').trim();
    if (part.length < 2) continue;
    if (STREETISH.test(parts[i]) && i < parts.length - 1) continue;
    if (/^\d/.test(parts[i])) continue; // "123 Main St"
    return titleCase(part);
  }
  return 'Unknown';
}
