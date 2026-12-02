/**
 * Helpers for the Event Impact Reports page: report date ranges, test-row
 * detection and address → city. Pairing events with collection-log entries
 * lives in shared/event-impact-pairing.ts (shared with the server reports).
 *
 * Kept free of React so it can be unit tested.
 */
// ---------------------------------------------------------------------------
// Date ranges
// ---------------------------------------------------------------------------

/**
 * Start and end (inclusive, local time) of a time preset. Weeks run Sunday to
 * Saturday. Every date is built fresh from (year, month, day) so a range never
 * inherits the day-of-month of `now` (setting day 35 on a December date is how
 * "This Week" used to run to Jan 4).
 */
export function getImpactDateRange(preset: string, now: Date = new Date()): { start: Date; end: Date } {
  const y = now.getFullYear();
  const m = now.getMonth();
  const d = now.getDate();
  const startOfDay = (year: number, month: number, day: number) => new Date(year, month, day, 0, 0, 0, 0);
  const endOfDay = (year: number, month: number, day: number) => new Date(year, month, day, 23, 59, 59, 999);

  switch (preset) {
    case 'this-week':
    case 'last-week': {
      const offset = preset === 'last-week' ? 7 : 0;
      const sunday = d - now.getDay() - offset;
      return { start: startOfDay(y, m, sunday), end: endOfDay(y, m, sunday + 6) };
    }
    case 'this-month':
      return { start: startOfDay(y, m, 1), end: endOfDay(y, m + 1, 0) };
    case 'last-month':
      return { start: startOfDay(y, m - 1, 1), end: endOfDay(y, m, 0) };
    case 'this-quarter': {
      const q = Math.floor(m / 3) * 3;
      return { start: startOfDay(y, q, 1), end: endOfDay(y, q + 3, 0) };
    }
    case 'last-quarter': {
      const q = Math.floor(m / 3) * 3 - 3; // -3 rolls back into last year
      return { start: startOfDay(y, q, 1), end: endOfDay(y, q + 3, 0) };
    }
    case 'this-year':
      return { start: startOfDay(y, 0, 1), end: endOfDay(y, 11, 31) };
    case 'last-year':
      return { start: startOfDay(y - 1, 0, 1), end: endOfDay(y - 1, 11, 31) };
    case 'all-time':
      return { start: startOfDay(2000, 0, 1), end: endOfDay(2100, 11, 31) };
    default:
      return { start: startOfDay(y, m - 1, d), end: endOfDay(y, m, d) };
  }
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
