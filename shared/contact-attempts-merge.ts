/**
 * Merging a contact-attempts change into the latest saved log.
 *
 * The forms that log, edit or delete a contact attempt send the whole
 * `contactAttemptsLog` array, built from the copy the browser loaded. If
 * someone else logged an attempt after that copy was loaded (another person,
 * or the same person in another tab), saving the stale array erased it.
 *
 * Now the form also sends `contactAttemptsLogBase`, the array it started from.
 * The server works out what this person changed (entries added, removed or
 * edited, where an edit is a remove plus an add) and applies only that to the
 * log as it is saved now. Attempts are then sorted by time and renumbered, the
 * same way the forms do it.
 *
 * It is a conflict only when this person edited an attempt that is no longer in
 * the saved log (someone else edited or deleted it first). Deleting an attempt
 * someone else already deleted is not a conflict.
 */

export type ContactAttemptEntry = {
  attemptNumber?: number;
  timestamp?: string;
  [key: string]: unknown;
};

export type ContactAttemptsMergeResult =
  | {
      ok: true;
      log: ContactAttemptEntry[];
      contactAttempts: number;
      lastContactAttempt: string | null;
    }
  | { ok: false; reason: string };

/** Identity of an entry: every field except its position number. */
function entryKey(entry: ContactAttemptEntry): string {
  const { attemptNumber: _ignored, ...rest } = entry ?? {};
  const sorted: Record<string, unknown> = {};
  for (const key of Object.keys(rest).sort()) {
    if (rest[key] !== undefined && rest[key] !== null) sorted[key] = rest[key];
  }
  return JSON.stringify(sorted);
}

function countKeys(entries: ContactAttemptEntry[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const entry of entries) {
    const key = entryKey(entry);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

/** Entries in `from` that are not in `minus`, counting repeats. */
function difference(from: ContactAttemptEntry[], minus: ContactAttemptEntry[]): ContactAttemptEntry[] {
  const remaining = countKeys(minus);
  const out: ContactAttemptEntry[] = [];
  for (const entry of from) {
    const key = entryKey(entry);
    const left = remaining.get(key) ?? 0;
    if (left > 0) remaining.set(key, left - 1);
    else out.push(entry);
  }
  return out;
}

function timeOf(entry: ContactAttemptEntry): number {
  const t = new Date(String(entry?.timestamp ?? '')).getTime();
  return Number.isNaN(t) ? 0 : t;
}

export function mergeContactAttemptsLog(
  current: unknown,
  base: unknown,
  incoming: unknown,
): ContactAttemptsMergeResult {
  const saved = Array.isArray(current) ? (current as ContactAttemptEntry[]) : [];
  const started = Array.isArray(base) ? (base as ContactAttemptEntry[]) : [];
  const wanted = Array.isArray(incoming) ? (incoming as ContactAttemptEntry[]) : [];

  const removed = difference(started, wanted);
  const added = difference(wanted, started);

  let result = [...saved];
  for (const entry of removed) {
    const key = entryKey(entry);
    const index = result.findIndex((e) => entryKey(e) === key);
    if (index >= 0) {
      result.splice(index, 1);
    } else if (added.length > 0) {
      return {
        ok: false,
        reason:
          'Someone else changed this contact attempt while you were editing it. Reload the event to see the latest attempts, then make your change again.',
      };
    }
    // Pure delete of an attempt someone already deleted: nothing to do.
  }
  result = [...result, ...added];

  // Stable sort by time, then renumber, matching the forms.
  result = result
    .map((entry, i) => ({ entry, i }))
    .sort((a, b) => timeOf(a.entry) - timeOf(b.entry) || a.i - b.i)
    .map(({ entry }, index) => ({ ...entry, attemptNumber: index + 1 }));

  const last = result[result.length - 1];
  return {
    ok: true,
    log: result,
    contactAttempts: result.length,
    lastContactAttempt: last?.timestamp ? String(last.timestamp) : null,
  };
}
