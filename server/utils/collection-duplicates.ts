import { storage } from '../storage-wrapper';
import { isLikelyDuplicateCollection, type CollectionLike } from '@shared/collection-checks';

type LoggedRow = CollectionLike & { createdBy?: string | null; createdByName?: string | null };

/**
 * The collections already logged, for the paths that save collections without
 * a person to ask (texts, photo scans, CSV import). Sending or importing the
 * same thing twice must not count it twice, but two real entries can look the
 * same (two volunteers each bringing 50 to one host on one day), so:
 *   - only entries that were logged BEFORE this batch count; entries saved
 *     during the batch are never matched against each other, and
 *   - each logged entry accounts for at most one new entry, so re-sending a
 *     whole sheet adds nothing while a genuinely repeated row still saves.
 * The forms use the 409 "save anyway?" check in the collections route instead.
 */
export class LoggedCollections {
  private constructor(private readonly unclaimed: LoggedRow[]) {}

  static async load(): Promise<LoggedCollections> {
    const rows = (await storage.getAllSandwichCollections()) as unknown as LoggedRow[];
    return new LoggedCollections([...rows]);
  }

  /**
   * If `entry` matches a logged entry not yet accounted for, marks that entry
   * used and returns it; otherwise null. With `sameSender`, only entries saved
   * by that same sender (createdBy and createdByName) count.
   */
  claimDuplicate(
    entry: CollectionLike,
    sameSender?: { createdBy?: string | null; createdByName?: string | null }
  ): LoggedRow | null {
    const index = this.unclaimed.findIndex(
      (row) =>
        isLikelyDuplicateCollection(entry, row) &&
        (!sameSender ||
          ((row.createdBy ?? null) === (sameSender.createdBy ?? null) &&
            (row.createdByName ?? null) === (sameSender.createdByName ?? null)))
    );
    if (index < 0) return null;
    return this.unclaimed.splice(index, 1)[0];
  }
}
