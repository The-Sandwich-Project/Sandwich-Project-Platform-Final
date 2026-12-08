/**
 * Date-range helpers for the Collections Log. collection_date is a plain
 * YYYY-MM-DD text column, so everything here compares calendar-day keys as
 * strings. `new Date("2026-11-01")` is UTC midnight, which is Oct 31 in
 * Eastern: that's how the range label and the "To" filter were a day off.
 */
import {
  formatDateOnly,
  getPresetDateRange,
  getTodayString,
  toDateOnlyKey,
} from '@shared/date-utils';

export type CollectionQuickRange = 'thisMonth' | 'last30Days';

/** The calendar range a quick filter selects, as YYYY-MM-DD keys. */
export function getCollectionQuickRange(
  quick: CollectionQuickRange,
  today: string = getTodayString()
): { start: string; end: string } {
  return getPresetDateRange(quick === 'thisMonth' ? 'this-month' : 'last-30-days', today)!;
}

/** True when a collection date falls in [from, to] (either end optional). */
export function isCollectionDateInRange(
  collectionDate: string | Date | null | undefined,
  from?: string | null,
  to?: string | null
): boolean {
  const key = toDateOnlyKey(collectionDate);
  if (!key) return false;
  const fromKey = toDateOnlyKey(from);
  const toKey = toDateOnlyKey(to);
  if (fromKey && key < fromKey) return false;
  if (toKey && key > toKey) return false;
  return true;
}

/**
 * The label under "Filtered Statistics".
 * Shows the range the user SELECTED (date filters, or the This Month /
 * Last 30 Days chip). Only when no date range is selected does it fall back
 * to the span of the matching entries, and then it says so.
 */
export function describeCollectionDateRange(opts: {
  from?: string | null;
  to?: string | null;
  quickRange?: CollectionQuickRange | null;
  dataDates?: Array<string | null | undefined>;
  today?: string;
}): string | null {
  let from = toDateOnlyKey(opts.from);
  let to = toDateOnlyKey(opts.to);
  if (opts.quickRange) {
    const q = getCollectionQuickRange(opts.quickRange, opts.today);
    // Both apply (they're ANDed in the filter), so show the overlap.
    from = from && from > q.start ? from : q.start;
    to = to && to < q.end ? to : q.end;
  }
  if (from && to) return `Date range: ${formatDateOnly(from)} – ${formatDateOnly(to)}`;
  if (from) return `Date range: from ${formatDateOnly(from)}`;
  if (to) return `Date range: through ${formatDateOnly(to)}`;

  const keys = (opts.dataDates ?? [])
    .map((d) => toDateOnlyKey(d))
    .filter((k): k is string => !!k)
    .sort();
  if (keys.length === 0) return null;
  return `Entries from ${formatDateOnly(keys[0])} – ${formatDateOnly(keys[keys.length - 1])}`;
}
