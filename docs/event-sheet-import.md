# Event Requests Google Sheet import: how it works and where it can fail

New event requests arrive as rows in the Event Requests Google Sheet (filled by
the website form). `server/background-sync-service.ts` runs
`syncFromGoogleSheets()` (`server/google-sheets-event-requests-sync.ts`) every
30 minutes, outside quiet hours; staff can also press "sync now".

## What one run does

1. Reads the header row (`A1:AZ1`) and finds each field's column by header
   name (`mapEventSheetColumns()` in `server/utils/event-sheet-columns.ts`).
2. Reads every data row (`A2:AZ`), drops completely empty ones.
3. For each row:
   - skips it if it has no organization, email or name;
   - gives it an `externalId` (from the sheet, or a hash of email + submitted-on + org + name);
   - checks whether it was already imported (by sheet row number, `externalId`,
     the old email-only hash, or org + date + contact);
   - if new, inserts it with `ON CONFLICT (external_id) DO NOTHING`.
4. Returns created / existing / skipped / failed counts.

**One-way and insert-only**: the app never writes to the sheet, and a row
that's already imported is never updated from the sheet, so staff edits in the
app are never overwritten. The flip side: a row imported wrong stays wrong
until someone fixes it in the app.

## Failure points

| # | What can go wrong | What happened before | Now |
|---|---|---|---|
| 1 | The header row is renamed, reordered or replaced so fewer than 5 headers are recognized | Fell back to **guessed fixed positions** (A = submitted on, B = name, C = email, …, commented "you may need to adjust") and imported every new row with fields in the wrong columns. Because imports are never updated, the bad rows stayed | The run stops with an error listing the headers it saw; nothing is imported. The sync reports failure (counts toward the consecutive-failure tracking) and imports normally once the header row is fixed or the aliases in `EVENT_SHEET_COLUMN_ALIASES` are updated |
| 2 | The sheet passes 1,000 rows | Data range was `A2:AZ1000`: row 1,001 onward was never read, silently | Range is `A2:AZ` (to the last row). The sheet had about 206 rows when this was checked, so nothing has been lost yet |
| 3 | A row has no organization, email or name | Inserted as a blank event request | Skipped, logged with its row number, and counted in the result |
| 4 | A row's insert throws (bad value, database error) | Logged; the run still reported plain success | Still logged and retried next run, and now counted: the result has `failed`, the message says "N FAILED to save", and the background sync logs a warning |
| 5 | One field's header isn't found (e.g. the date column) | Logged a warning; that field is empty for every row | Unchanged (warning still logged). Consider making the date column required |
| 6 | Unrecognized status text in the sheet | Logged; default status used | Unchanged (`normalizeSheetStatus`) |
| 7 | A row is edited in the sheet after import | Change never reaches the app (by design) | Unchanged. Staff must update the app |
| 8 | Same request submitted twice | Caught by the dedupe checks in step 3 when email / org / date / name match; different spellings can still create a duplicate | Unchanged; the returning-organization badges help staff spot these |
| 9 | Google API is down or credentials expire | Run fails, retried in 30 minutes | Unchanged |

## Not done (candidates for later)

- Validate each row against the `event_requests` insert schema before inserting
  (it's inserted `as any` today). The status CHECK in the event foreign-keys PR
  will catch bad statuses once merged, but nothing catches, for example, an impossible date.
- Alert a human (not only the log) after N consecutive failed syncs.

## Tests

`tests/unit/event-sheet-import-safeguards.test.ts`: header mapping, the abort on
unrecognized headers (through the real `readEventRequestsSheet` with a fake
Sheets client), the uncapped range, row skipping, and the result message.
