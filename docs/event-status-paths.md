# Event status: the rules and every path that changes it

The status workflow is defined in `shared/event-status-workflow.ts`. This page
lists the rules that apply to every status change, and every code path that
writes `event_requests.status`, with whether it follows them.

## The rules

Transitions are **allow-all by design**: staff can move an event from any
status to any other (for example, `new` → `completed` to correct a record).
What *is* checked, on every path, by `validateStatusChange()` in
`server/utils/status-change-validation.ts`:

| Moving to | Requirement | Error code |
|---|---|---|
| any status | must be a current status (not unknown, not the retired `rescheduled`) | `INVALID_STATUS_TRANSITION` |
| `declined` | a reason (`declinedReason`, or a note field from `STATUS_REASON_SATISFYING_FIELDS`) | `MISSING_REASON` |
| `cancelled` | a reason (`cancelledReason`, or a note field) | `MISSING_REASON` |
| `non_event` | a reason (`nonEventReason`, or a note field) | `MISSING_REASON` |
| `scheduled` | an event date (`scheduledEventDate` or `desiredEventDate`) | `MISSING_EVENT_DATE` |

Every status change also stamps `status_changed_at`.

### Overriding a rule ("Save anyway")

The reason and date rules are **warnings staff can override**, not hard
blocks: the team needs to be able to force a status to correct a record.

1. A change that breaks one gets a 400 with the rule's message and
   `canOverride: true`.
2. `apiRequest` (`client/src/lib/queryClient.ts`), which every status change in
   the app goes through, shows the message with "Save anyway?". On yes it
   resends the request with `acknowledgeStatusWarnings: true`
   (`shared/status-override.ts`). The reason dialog's **Skip reason** button
   leads to the same question.
3. The server saves it and writes an `audit_logs` row
   (`action = 'STATUS_RULE_OVERRIDE'`, `table_name = 'event_requests'`, with
   the old and new status, the rule, the route and the user), via
   `recordStatusOverride()` in `server/utils/status-rule-override.ts`.

Not overridable: an unknown or retired status value
(`INVALID_STATUS_TRANSITION`). The external intake API can't override either;
it's another system, not a signed-in person.

To list overrides:

```sql
SELECT timestamp, user_id, record_id AS event_id, old_data, new_data
FROM audit_logs WHERE action = 'STATUS_RULE_OVERRIDE' ORDER BY timestamp DESC;
```

The database enforces the value list too: the `event_requests_status_check`
constraint (migration `20261213_event_domain_foreign_keys.sql`) rejects any
status not in `EVENT_STATUSES`.

### Automatic transitions

| From | To | When | Where |
|---|---|---|---|
| `new` | `in_process` | first contact: toolkit sent, follow-up email/call logged, contact completed | `statusAfterFirstContact()`; the follow-up and contact-completed routes do the same check inside their atomic SQL (`CASE WHEN er.status = 'new'`) |
| `scheduled` | `completed` | the event date is before today (Eastern) | nightly cron `autoCompletePassedEvents` and the 30-minute sheet sync, both via `server/utils/auto-complete-eligibility.ts` |
| `scheduled` (date removed) | `in_process` + `needs_new_date_since` | a scheduled event loses its date | `statusTransitionEffects()` in `server/utils/status-transition-effects.ts` |
| any | `standby` stamps | moving to standby sets the standby date and a check-back a week out | `statusTransitionEffects()` |

## Every path that writes status

| Path | Follows the rules? |
|---|---|
| `PATCH /api/event-requests/:id` (edit form, quick status menu) | yes (the original implementation) |
| `PUT /api/event-requests/:id` | yes (fixed in this branch's first commit, EF-18) |
| `PATCH /:id/event-details` | can't change status any more; a `status` sent there is ignored (first commit, EF-26) |
| Admin status endpoint (`server/routes/admin-events.ts`) | yes (first commit) |
| External intake API (`server/routes/external-event-requests.ts`) | yes (first commit) |
| Live-edit socket | can't change status (status is a protected field) |
| `POST /complete-event-details` | **fixed here**: used to "skip validation entirely" and schedule with no date; now needs a date, 404s on an unknown id, stamps `statusChangedAt` |
| `POST /follow-up` | **fixed here**: used to set `in_process` on any event (a call logged on a scheduled event moved it back); now only `new` moves |
| `PATCH /:id/toolkit-sent` | **fixed here**: same problem, reachable from standby/stalled/cancelled cards in My Assignments; now only `new` moves, and the toast and contact-log note say what actually happened |
| `PATCH /:id/details` (contact completed) | yes (already used the `new`-only CASE) |
| Notification Approve / Decline (`server/routes/notifications/actions.ts`) | **fixed here**: no rules, no `statusChangedAt`, worked on deleted events, Undo always reset to `new`, failures were 500s. Now: same rules (approve needs a date, decline needs a reason, taken from the action's `reason` if sent), deleted events refused, Undo restores the previous status, rule failures are 400s with the rule's message |
| Nightly auto-complete cron | yes; fixed in the auto-complete branch (soft-deleted events skipped, Eastern "today", `statusChangedAt`) |
| Sheet sync auto-complete | same as above |
| Sheet import of new rows | inserts with the sheet's mapped status; existing rows are never overwritten (`onConflictDoNothing`) |
| Admin one-off importers (`server/routes/import-events.ts`, `server/import-scheduled-events.ts`, `server/routes/planning-sheet-import.ts`) | insert historical rows with a fixed status; not part of the live workflow |

## Tests

- `tests/unit/status-change-validation.test.ts`: the shared rules and the PATCH / PUT / admin / external paths.
- `tests/unit/status-side-paths.test.ts`: toolkit-sent, follow-up, complete-event-details, notification approve / decline / undo.
- `tests/unit/status-override.test.ts` and `client/src/lib/__tests__/status-override-request.test.ts`: "Save anyway" on every path, the audit row, and what can't be overridden.
- `tests/unit/auto-complete-eligibility.test.ts` (auto-complete branch): which events the automatic jobs complete.
