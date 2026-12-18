# Updating an app event from the planning sheet

After an event is pushed to the planning sheet, the team keeps editing that row
there. This flow brings those edits back into the app. It runs **only when a
person clicks it** on the sheet. Nothing runs on a timer.

## How it works

1. Someone runs **Update Row in App** from the sheet's menu and enters the row number
   (or answers "yes" when **Send Row to App** says the event already exists).
2. The script sends the row to `POST /api/event-requests/import-from-sheets/preview-update`.
   This call is read-only: the app finds the matching event and returns what would change.
3. The script asks Yes/No about each change (plain pop-ups, not an HTML checklist,
   which breaks for people signed into several Google accounts). The person picks the
   right event if there's more than one, and answers No to anything they don't want sent.
   Values can't be edited in the pop-ups on purpose: to change one, fix the cell on
   the sheet and run it again, so the sheet and the app agree.
4. The script sends the row, the preview's `token` and the `fields` answered Yes to
   `POST /api/event-requests/import-from-sheets/apply-update`. The app works out the
   changes again and **refuses** if they no longer match what was shown (someone edited
   the event or the row in between).

Both endpoints use the same `x-api-key` header (`GOOGLE_SHEETS_API_KEY` on the server,
`APP_API_KEY` in the sheet's script properties) and the same row payload as the existing
"send row to app" (`/import-from-sheets`). The staffing column arrives as
`'Volunteer/Driver Needed'`; the server reads that key (and `'Staffing'`).

## What can change

| Field | Rule |
|---|---|
| Date | Updated. The app matches by group name and the nearest date, so a moved date still finds its event. |
| Group name | Not changed. It matches the event's organization name, or else the organization and department together ("Emory University Biology Dept"; punctuation, case and `&`/"and" ignored). The app writes new rows' Group Name that way: organization, a space, department, no dash. |
| Start, end and pick-up times | Updated, normalized to `HH:MM` |
| Sandwich estimate | Updated (ranges like `200-300` are kept) |
| Sandwich types | Updated when the *set* of types differs. If there are several types, the count is split evenly between them. |
| Final # sandwiches | Updated. This is the reference-only `actualSandwichCount`. Official totals still come from the collections log. |
| Drivers, volunteers, van driver | Updated from the Volunteer/Driver Needed cell. Several names per role are fine, separated by commas, `;`, `&` or `and` (`D: Katie & Kim`). People already assigned are kept, matched by name (first name is enough). New names become a user only if exactly one active user matches; otherwise they're saved as typed. A role removed from the cell is cleared. `VD` sets "van driver needed" (and `VD: name` the van driver's name); it is a separate need and never adds or removes a regular driver. A cell with `VD` but no `D` leaves the app's regular drivers alone. The speaker role was retired, so an old `S` counts as a volunteer and the speaker columns are never touched. |
| Notes (ALL DETAILS, Notes, Add'l Notes, Waiting On) | **Appended** to planning notes, never replacing them. Only text the event doesn't already have is added; text the app itself pushed (the request message in ALL DETAILS, the next action in Waiting On) is skipped. |
| Cancelled | A "yes" cancels the app event, recording "Marked cancelled on the planning sheet" as the reason if none is set. One-way: a blank or "no" never un-cancels, and a completed event is left alone (shown as a note). |
| Contact name, email, phone, address, recipient | **Fill-only.** Added if the app has nothing. Never overwritten. A difference shows up as a note. |

Never touched: any other status change, TSP contact, group name, toolkit, anything else.
**A blank sheet cell never clears an app value.** A blank Staffing cell leaves staffing alone.

Every applied update writes an audit-log entry (`actionType: PLANNING_SHEET_UPDATE`)
listing each field's old and new value.

## Apps Script

> **The live Apps Script in the planning sheet (`Code.gs`) is the source of truth.** The code
> below is a copy of its **SEND ROW TO APP** section, last synced 2026-12-17, and it can go
> stale: the live script gets edited directly. Before changing anything here, or suggesting a
> change to the script, check it against the live version first.

It builds on what that script already has, so nothing new needs setting up:

- `colsFor_(sheet)`: the per-tab column map, found by header, so the same code reads both
  "2026 Groups" and "2027 Groups" (their headers differ; the column order is the same)
- `getRowSyncId_(sheet, rowNum)`: the row's `sync_id`
- `ROW_WIDTH`, `isDate_`, `fmtDate_`, `formatTime_`: the existing helpers
- `CONFIG.APP_IMPORT_URL`: the existing `.../api/event-requests/import-from-sheets` URL.
  The two new endpoints sit under it (`/preview-update`, `/apply-update`).
- The `APP_API_KEY` script property: the existing key

What changes:

1. The payload is built in one place, `buildAppPayload_()`, so "send" and "update" send
   exactly the same row data. It reads each column by header from the row's own tab
   (`colsFor_(sheet)`); a column it can't find is sent empty, with a console warning.
   Besides the original fields it sends `Pick up next day`, `Van needed for?`,
   `TSP Shopping` and `syncId` (the row's `sync_id`, which links the row to its event).
   It doesn't send `Sent toolkit`: the sheet has no such column, and the app treats it as
   optional.
2. `sendRowToApp()` works as before. When the app answers "already exists" (409), it now
   offers to run an update instead.
3. New **`updateRowInApp()`**: asks for a row number (like send does), asks Yes/No per change,
   and applies the Yes answers.
4. When the row's date matches none of the group's events in the app, the "which event?"
   list ends with **None of these: send row N to the app as a new event**, and a single
   event on another date asks "Is it the same event?" (No sends the row as a new event).
   Both use the Send Row to App path (`createRowInApp_`). The app only refuses a new event
   for the same group on the same date, so a different-date row is created normally.

Add `updateRowInApp` to the sheet's custom menu next to `sendRowToApp`, for example
`.addItem('Update Row in App', 'updateRowInApp')` in your existing `onOpen()`.

```javascript
// COPY of the live Apps Script, last synced 2026-12-17. The live script in the
// sheet is the source of truth and this copy can go stale: check any change
// against the live version first.
//
// ============================= SEND ROW TO APP ============================
//
// Live sheet layout (checked Nov 2026): A=Date ... N="Final # of Sandwiches",
// O="#'s added to app", P="Follow-up email sent", Z="Planning/Contact Notes",
// AA="sync_id" (a row ID), AB=no header. Columns are found by header per tab
// (colsFor_), so the same code reads every Groups tab.
//
// The payload deliberately leaves out:
//   O  (#'s added to app)    - maintained on the sheet, not an event field
//   P  (Follow-up email sent) - not an event field the app reads
// The row's sync_id is sent as `syncId` (a row ID that links the row to its
// event), never as notes: sending it as "Add'l Notes" once put
// "Additional Notes: <id>" into planning notes.
//
// buildAppPayload_ is shared by Send Row to App and Update Row in App, so both
// always send exactly the same data.

/** The row payload (see the notes above for what's left out and why). */
function buildAppPayload_(sheet, rowNum) {
  const C = colsFor_(sheet);
  const data = sheet.getRange(rowNum, 1, 1, ROW_WIDTH).getValues()[0];
  const get = function (field) {
    if (C[field] < 0) {
      console.warn('Row send: header for ' + field + ' not found on "' + sheet.getName() + '"; sending empty.');
      return '';
    }
    const v = data[C[field]];
    return (v === undefined || v === null) ? '' : v;
  };
  return {
    'date': isDate_(get('DATE')) ? fmtDate_(get('DATE'), 'yyyy-MM-dd') : get('DATE'),
    'Day of Week': get('DAY'),
    'Group Name': get('GROUP'),
    'Event Start time (MUST when volunteer needed)': formatTime_(get('START')),
    'Event end time (MUST when volunteer needed)': formatTime_(get('END')),
    'Pick up time': formatTime_(get('PICKUP')),
    'Pick up next day': get('PICKUP_NEXT_DAY'),
    'ALL DETAILS': get('DETAILS'),
    'Van Booked?': get('VAN'),
    'Van needed for?': get('VAN_PURPOSE'),
    'Volunteer/Driver Needed': get('VOLUNTEER'),
    'Estimate # sandwiches': get('ESTIMATE'),
    'Deli or PBJ?': get('SANDWICH_TYPE'),
    'Final # sandwiches made': get('FINAL'),
    'TSP Shopping': get('TSP_SHOPPING'),
    'Contact Name': get('CONTACT_NAME'),
    'Email Address': get('CONTACT_EMAIL'),
    'Contact Cell Number': get('CONTACT_PHONE'),
    'TSP Contact': get('TSP_CONTACT'),
    'Address': get('ADDRESS'),
    'Planned Recipient/Host Home': get('PLANNED_RECIPIENT'),
    'Cancelled': get('CANCELLED'),
    'Notes': get('NOTES'),
    'Waiting On': get('WAITING_ON'),
    'syncId': getRowSyncId_(sheet, rowNum)
  };
}

function getApiKey_() {
  const apiKey = PropertiesService.getScriptProperties().getProperty('APP_API_KEY');
  if (!apiKey) {
    SpreadsheetApp.getUi().alert('Missing API key.\n\nSet it once: Project Settings > Script Properties > add a property named APP_API_KEY with your key as the value. Then try again.');
  }
  return apiKey;
}

/** Ask for a row number. Returns the number, or null if cancelled/invalid. */
function promptRowNumber_(title) {
  const ui = SpreadsheetApp.getUi();
  const sheet = SpreadsheetApp.getActiveSheet();
  const response = ui.prompt(title, 'Enter the row number:', ui.ButtonSet.OK_CANCEL);
  if (response.getSelectedButton() !== ui.Button.OK) return null;
  const rowNum = parseInt(response.getResponseText().trim(), 10);
  if (isNaN(rowNum) || rowNum < 2) { ui.alert('Please enter a valid row number (2 or higher)'); return null; }
  if (rowNum > sheet.getLastRow()) { ui.alert('Row ' + rowNum + " doesn't exist. Last row is " + sheet.getLastRow()); return null; }
  return rowNum;
}

/** POST to the import URL plus an optional suffix. Returns { code, body, text }. */
function postToApp_(suffix, payload, apiKey) {
  const url = CONFIG.APP_IMPORT_URL.replace(/\/+$/, '') + (suffix || '');
  const res = UrlFetchApp.fetch(url, {
    method: 'post',
    contentType: 'application/json',
    headers: { 'x-api-key': apiKey },
    payload: JSON.stringify(payload),
    muteHttpExceptions: true
  });
  const text = res.getContentText();
  let body = {};
  try { body = JSON.parse(text); } catch (e) {}
  return { code: res.getResponseCode(), body: body, text: text };
}

function sendRowToApp() {
  const ui = SpreadsheetApp.getUi();
  const sheet = SpreadsheetApp.getActiveSheet();
  const rowNum = promptRowNumber_('Send Row to App');
  if (!rowNum) return;
  const apiKey = getApiKey_();
  if (!apiKey) return;

  try {
    createRowInApp_(sheet, rowNum, apiKey, true);
  } catch (err) {
    ui.alert('Error: ' + err.toString());
  }
}

/**
 * Send the row to the app as a NEW event. `offerUpdate`: on "already exists"
 * (409), offer Update Row in App instead. Update Row passes false when the
 * person picked "none of these" there, so the two never loop into each other.
 */
function createRowInApp_(sheet, rowNum, apiKey, offerUpdate) {
  const ui = SpreadsheetApp.getUi();
  const res = postToApp_('', buildAppPayload_(sheet, rowNum), apiKey);
  if (res.code === 201) {
    ui.alert('Success! Event sent to app.\n\n' + res.text);
  } else if (res.code === 409 && offerUpdate) {
    // Already in the app: offer to update it from this row instead.
    const again = ui.alert(
      'This event is already in the app.\n\n' + (res.body.error || '') +
      '\n\nUpdate it from this row instead?', ui.ButtonSet.YES_NO);
    if (again === ui.Button.YES) runRowUpdate_(sheet, rowNum, apiKey);
  } else if (res.code === 409) {
    ui.alert('Not created: the app already has this event.\n\n' + (res.body.error || '') +
      '\n\nRun Update Row in App and pick it from the list.');
  } else {
    ui.alert('Response: ' + res.code + '\n\n' + res.text.substring(0, 500));
  }
}

// ============================ UPDATE ROW IN APP ===========================
//
// For a row that's already in the app: asks Yes/No about each change,
// and applies only the Yes answers. Blank cells never clear anything in the app.

function updateRowInApp() {
  const sheet = SpreadsheetApp.getActiveSheet();
  const rowNum = promptRowNumber_('Update Row in App');
  if (!rowNum) return;
  const apiKey = getApiKey_();
  if (!apiKey) return;
  try {
    runRowUpdate_(sheet, rowNum, apiKey);
  } catch (err) {
    SpreadsheetApp.getUi().alert('Error: ' + err.toString());
  }
}

function runRowUpdate_(sheet, rowNum, apiKey) {
  const ui = SpreadsheetApp.getUi();
  const payload = buildAppPayload_(sheet, rowNum);
  if (!payload['Group Name']) { ui.alert('Row ' + rowNum + ' has no Group Name.'); return; }

  const preview = postToApp_('/preview-update', payload, apiKey);
  if (preview.code !== 200) {
    ui.alert('The app could not preview this row: ' + (preview.body.error || preview.code));
    return;
  }
  const candidates = preview.body.candidates || [];
  if (candidates.length === 0) { ui.alert(preview.body.message || 'No matching event in the app.'); return; }

  // The exact same-day match when there is one (don't assume it's first).
  let pick = (preview.body.match === 'exact' && candidates.find(function (c) { return c.dateMatches; })) || candidates[0];
  // Ask which event when it isn't a clean single match on the same date.
  // The last choice is "none of these": the row is a different event from the
  // same group (say, a repeat visit), so send it to the app as a new event.
  if (preview.body.match === 'ambiguous' || (preview.body.match === 'date_differs' && candidates.length > 1)) {
    const noneNumber = candidates.length + 1;
    const list = candidates.map(function (c, i) {
      return (i + 1) + '. ' + c.organizationName + ' on ' + (c.appDate || 'no date') +
        ' (' + c.status + ', ' + c.changes.length + ' change' + (c.changes.length === 1 ? '' : 's') + ')';
    }).join('\n') + '\n' + noneNumber + '. None of these: send row ' + rowNum + ' to the app as a new event';
    const answer = ui.prompt('Which app event is row ' + rowNum + '?', list + '\n\nType the number:', ui.ButtonSet.OK_CANCEL);
    if (answer.getSelectedButton() !== ui.Button.OK) return;
    const n = parseInt(answer.getResponseText(), 10);
    if (n === noneNumber) { createRowInApp_(sheet, rowNum, apiKey, false); return; }
    if (!(n >= 1 && n <= candidates.length)) { ui.alert('That is not one of the numbers.'); return; }
    pick = candidates[n - 1];
  } else if (preview.body.match === 'date_differs') {
    // One event for this group, on a different date: it may be another visit.
    const same = ui.alert(
      'Row ' + rowNum + ' is ' + (payload.date || 'undated') + ', but the app has "' + pick.organizationName +
        '" on ' + (pick.appDate || 'no date') + '.',
      'Is it the same event?\n\nYes: update that event from this row.\nNo: send this row to the app as a new event.',
      ui.ButtonSet.YES_NO_CANCEL
    );
    if (same === ui.Button.NO) { createRowInApp_(sheet, rowNum, apiKey, false); return; }
    if (same !== ui.Button.YES) return;
  }

  if (pick.changes.length === 0) {
    ui.alert('The app is already up to date for row ' + rowNum + '.' +
      (pick.notes.length ? '\n\nNotes:\n- ' + pick.notes.join('\n- ') : ''));
    return;
  }

  // One Yes/No per change. (Plain pop-ups, not an HTML checklist: an HTML
  // dialog's button runs under Chrome's FIRST signed-in Google account, which
  // breaks for anyone signed into more than one account. These pop-ups run as
  // the person using the sheet.)
  const intro =
    'Row ' + rowNum + ' → "' + pick.organizationName + '" in the app.\n\n' +
    (pick.dateMatches ? '' : '⚠ The app has a different date for this event (' + (pick.appDate || 'none') +
      '). Make sure this is the right one.\n\n') +
    pick.changes.length + ' change' + (pick.changes.length === 1 ? '' : 's') +
    ' found. You\'ll be asked about each one.' +
    (pick.notes.length ? '\n\nNot changed:\n- ' + pick.notes.join('\n- ') : '');
  if (ui.alert('Update row in app', intro, ui.ButtonSet.OK_CANCEL) !== ui.Button.OK) return;

  const fields = [];
  for (let i = 0; i < pick.changes.length; i++) {
    const c = pick.changes[i];
    const answer = ui.alert(
      'Change ' + (i + 1) + ' of ' + pick.changes.length + ': ' + c.label,
      'App now:  ' + (c.from || '(empty)') + '\nSheet says:  ' + c.to +
        '\n\nSend this to the app?\n(Cancel stops without sending anything.)',
      ui.ButtonSet.YES_NO_CANCEL
    );
    if (answer === ui.Button.CANCEL || answer === ui.Button.CLOSE) {
      ui.alert('Stopped. Nothing was sent to the app.');
      return;
    }
    if (answer === ui.Button.YES) fields.push(c.field);
  }
  if (fields.length === 0) { ui.alert('Nothing was picked, so nothing was sent.'); return; }

  // Re-read the row: if someone edited it while the questions were open, stop
  // instead of sending what the person saw (which is no longer the sheet).
  const fresh = buildAppPayload_(sheet, rowNum);
  if (rowFingerprint_(fresh) !== rowFingerprint_(payload)) {
    ui.alert('Row ' + rowNum + ' was edited while you were answering, so nothing was sent. Run Update Row in App again.');
    return;
  }
  fresh.eventId = pick.eventId;
  fresh.token = pick.token;
  fresh.fields = fields;
  const res = postToApp_('/apply-update', fresh, apiKey);
  if (res.code === 200) {
    ui.alert(res.body.updated
      ? 'Updated in the app (' + fields.length + ' change' + (fields.length === 1 ? '' : 's') + ').'
      : (res.body.message || 'Nothing to update.'));
    return;
  }
  ui.alert('The app did not update: ' + (res.body.error || ('HTTP ' + res.code)));
}

/** A short fingerprint of the row payload, made the same way every time. */
function rowFingerprint_(payload) {
  const keys = Object.keys(payload).sort();
  const text = keys.map(function (k) {
    const v = payload[k];
    const s = v instanceof Date ? v.toISOString() : (v == null ? '' : String(v).trim());
    return k + '=' + s;
  }).join('\n');
  return Utilities.base64Encode(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, text, Utilities.Charset.UTF_8));
}

function setApiKeyHelp() {
  SpreadsheetApp.getUi().alert(
    'To set the app API key:\n\n' +
    '1. Extensions > Apps Script\n' +
    '2. Project Settings (gear icon)\n' +
    '3. Scroll to Script Properties > Add property\n' +
    '4. Property: APP_API_KEY   Value: <your key>\n\n' +
    'sendRowToApp() reads it from there so the key is never stored in the code.');
}
```

## Known gaps

- **Live column layout (checked Nov 2026).** The app's `PLANNING_SHEET_COLUMNS` was
  written for an older layout (the script's payload now finds columns by header, via
  `colsFor_`). On the live sheet,
  P is "Follow-up email sent" (was Social Post), AA is `sync_id` (a per-row ID, was
  "Add'l Notes") and AB has no header (was "Waiting On"). The payload no longer sends
  AA as "Add'l Notes", the server ignores any note that's only an ID, and the app never
  writes O, P or AB (`SHEET_OWNED_COLUMNS`). See "Row IDs (`sync_id`)" below for AA.

- **Row IDs (`sync_id`).** Each event stores its sheet row's ID in
  `event_requests.planning_sheet_sync_id` (lowercase UUID, unique). The column is found by
  its header, `sync_id` (or "Event ID"); on the "2027 Groups" tab (formerly "Preliminary 2027") it's AW.
  - **Push from the app:** matches the row by ID first, then by group name + date (never
    taking a row another event is linked to). A new row gets a fresh ID written into its
    `sync_id` cell. A matched row with a blank `sync_id` gets one too; an existing ID is never
    overwritten, only adopted.
  - **Send Row to App / Update Row in App:** accept an optional top-level `syncId` (the
    row's `sync_id`; never send it as `eventId`, which is the app's numeric event id). Send
    refuses a row already linked to an event (409, with its link) and links the new event.
    Update's preview returns the linked event as `match: 'linked'` even if the date or name
    changed, and apply links the event when it isn't yet.
  - **In-app import** skips rows already linked to an event and links the ones it creates.
  - **Existing events:** `npm run planning:link-sync-ids -- --dry-run` (then `--apply`) links
    them to rows that already have an ID. Database from `TARGET_DATABASE_URL`.
  - IDs on rows the app didn't write come from the sheet (its Apps Script stamps blank
    `sync_id` cells); the app adopts them the first time it matches the row.

- **Use Update Row in App for rows already in the app.** The script sends `syncId` (since
  2026-12-17), so a row linked to an event is recognized even after its date or name changes.
  A row that isn't linked yet is only recognized when the group name *and* the date both
  match; if the date was changed on the sheet, Send creates a **second** event instead of
  offering an update.

- If the **group name** is changed on the sheet, the preview won't find the event by name
  unless the row is linked by `syncId`. The script can also send `eventId` directly.
- "Send row to app" (`/import-from-sheets`, the create path) reads Staffing and sandwich
  types with the same code as this update flow (`staffingForNewEvent`,
  `sandwichTypesForNewEvent`), so creating an event from a row and then updating it from the
  same row shows no changes.
- Events created by "send row to app" before that fix stored sandwich types as a JSON string
  of labels like `"Pbj"`. `migrations/20261101_heal_sheet_import_sandwich_types.sql` converts
  them to real arrays with the app's keys on the next boot.
- The van driver is its own need, as in `shared/driver-coverage.ts`. `VD` (also `VD1`,
  `Van driver:`) only sets "van driver needed", and `VD: <names>` fills the app's free-text
  van driver field, unless a real van driver is linked in the app. A VD entry never counts
  as a regular driver. A cell with `VD` and no `D` (e.g. `VD: Sam`, `V: Ann, VD`) leaves the
  app's regular drivers alone: older pushes wrote a van event's drivers under `VD`, so a
  missing `D` there doesn't mean "no drivers". The push now writes regular drivers under `D`
  and the van separately (`D: Katie, VD: Sam`, or `VD1` while nobody drives the van; nothing
  for a DHL van); see `formatStaffingColumn` / `staffingInfoForEvent` in
  `server/planning-sheet-sync-service.ts`.
