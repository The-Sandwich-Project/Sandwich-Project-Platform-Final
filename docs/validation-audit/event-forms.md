# Priority 2 — Event form validation audit

**Re-verified against `main` @ `f9bdb3de2` (2026-11-30).** This is read-only: no application code, schema or database was changed.

This updates the earlier audit (commit `6f5f7258f`, written against code about 460 commits older). Every finding was re-checked in current code. The test-provable ones were re-run (see [Proof tests](#proof-tests)). New write paths added since then were audited too.

**Deliverable:** the forms and endpoints that accept invalid data, with exact file locations and a proposed fix for each.

---

## Summary

| | Count |
|---|---|
| Earlier findings still present | **21** |
| Earlier findings fixed since | **1** (EF-12, part: signup role change now validates the role) |
| Earlier findings reclassified as product decisions | **4** (EF-09, EF-10, EF-11, EF-19) |
| **New findings** (paths added or missed before) | **4** (EF-26 to EF-29) |
| Proof tests | **20 of 20 pass**: the gaps they prove are still present |

**Most important:** five separate ways to **write `status` (or any column) while skipping the rules that `PATCH /:id` enforces**:

| Path | File | Checks status value? | Transition rule? | Reason required? |
|---|---|---|---|---|
| `PATCH /:id` (main edit form) | `event-requests-legacy.ts:2781` | normalized | yes `:2983` | yes `:3001` |
| `PUT /:id` | `event-requests-legacy.ts:3469` | normalized | **no** | **no** |
| `PATCH /:id/event-details` | `event-requests-legacy.ts:2613` | **no** | **no** | **no** |
| Live-edit socket `field-update` | `socket-collaboration.ts:788` | **no** | **no** | **no** |
| External API `PATCH /api/external/event-requests/:id` | `external-event-requests.ts:153` | **no** | **no** | **no** |
| Admin `PATCH /api/admin/events/:id/status` | `admin-events.ts:179` | yes `:215` | n/a (admin) | **no** |

Transitions are intentionally allow-all (staff override), so "transition rule" here only matters for retired statuses. Reasons and valid values, however, should hold on every path.

---

## Findings by entry point

Severity: **High** = invalid or unaudited data can reach the record through a normal UI or API path. **Medium** = wrong data with limited reach. **Low** = cosmetic or format.
Status: **Present** (still in current `main`), **Fixed**, **New**.

### 1. New event creation

| ID | Where | Invalid input accepted | Sev | Status | Proposed fix |
|---|---|---|---|---|---|
| EF-08 | `shared/schema.ts:3677` (`insertEventRequestSchema.status: z.string()`); form `EventSchedulingForm.tsx` | `status: 'party_time'`, or `status: 'completed'` on a brand-new request with no date | High | **Partly fixed** on `fix/save-checks`: unknown values rejected (proof flipped); creating straight into a real status stays allowed (staff override) | `status: z.enum(EVENT_STATUSES).optional()`; plus a DB `CHECK` on allowed values (Priority 1 follow-up) |
| EF-15 | `event-requests-legacy.ts:733` (`POST /import-from-sheets`) | The import builds the row by hand and calls `createEventRequest(... as any)`; `insertEventRequestSchema` is never applied on this path | High | Present | Run `insertEventRequestSchema.parse` on the built object, as `POST /` does at `:2112` |
| EF-01 | `shared/schema.ts:4029` (`importFromSheetsSchema['Email Address']: z.string()`) | `'not-an-email'` stored as the contact email | Medium | Present (proof ✅) | `z.string().email().optional()` (or the same present-only refine the create schema uses at `:3632`) |
| EF-16 | `external-event-requests.ts:153-243` | The allow-list includes `status` with no checks (`:217`). It also lists column names that don't exist (`eventLocation` `:202`, `locationAddress` `:203`, `expectedAttendance`, `estimatedSandwiches`, `eventType`, `isRecurring`, `internalNotes`…), so those updates are **silently dropped** | High | Present | Map external names to real columns; validate `status` with `EVENT_STATUSES` + `requiresReason`; return 400 for unknown fields |

### 2. Editing existing events

| ID | Where | Invalid input accepted | Sev | Status | Proposed fix |
|---|---|---|---|---|---|
| EF-17 | `event-requests-legacy.ts:2788` (`const updates = req.body`); schema check at `:2807-2830` is **log-only** ("SHADOW VALIDATION… never rejects") | Any column can be written with any type-compatible value; field-level rules are never enforced | High | Present | Turn the shadow check into a real one (reject on failure), as `docs/event-request-save-path-consolidation.md` plans |
| EF-18 | `PUT /:id` `event-requests-legacy.ts:3469-4064`, body at `:3476` | No `requiresReason`: `declined`/`cancelled`/`non_event` with no reason. Only checks a future date for `in_process` (`:3578`) and a date for `scheduled` (`:3616`) | High | Present | Share PATCH's reason check (`:3001-3040`), or retire PUT if no live caller needs it |
| **EF-26** | `PATCH /:id/event-details` `event-requests-legacy.ts:2613-2700`, body at `:2620` | Whole body written after normalizers (`:2637`); **`status` accepted with no value, transition or reason check** | High | **New** | Allow-list the detail fields this route exists for; strip or reject `status` |
| **EF-27** | Live-edit socket `socket-collaboration.ts:788-835`; `FieldUpdateSchema` `:104-111` (`fieldName: z.string()`, `value: z.any()`) | Any user with edit permission can set **any column to any value**, including `status`, audit stamps and assignment arrays | High | **New** | Allow-list editable fields; validate `value` with the field's schema (`eventRequestPatchSchema.shape[fieldName]`); route status changes to the status endpoint |
| EF-19 | `event-requests-legacy.ts:2871-2883` | No optimistic locking: `_expectedVersion` is stripped and the row lock was removed | — | **Product decision** | Removed deliberately (false "someone else edited" errors; see the comment at `:2871`). If co-editing becomes a problem, add a field-level conflict check as that comment suggests |

### 3. Scheduling and rescheduling

| ID | Where | Invalid input accepted | Sev | Status | Proposed fix |
|---|---|---|---|---|---|
| EF-13 | `RescheduleDialog.tsx` (date only); `shared/schema.ts:3679` / `:3687` | Reschedule to the same or an earlier date; any past `desiredEventDate` on create | Medium | Present (proof ✅) | Warn (not block) on past dates, using the server's Eastern-day helpers (`isDateInPast`); reject a "new" date equal to the current one |
| EF-05 | `shared/schema.ts:3717-3718` (`eventStartTime`/`eventEndTime: z.string()`) | `'99:99 banana'`; end before start | Low | **Fixed** on `fix/save-checks` (proof flipped to assert rejection) | Shared `HH:MM` regex plus end-after-start refine (the health report found 6 such rows) |

### 4. Cancellation, decline and other status changes

| ID | Where | Invalid input accepted | Sev | Status | Proposed fix |
|---|---|---|---|---|---|
| **EF-28** | Admin status endpoint `admin-events.ts:179-256`; reason read at `:195` but optional | Admin can set `declined`/`cancelled`/`non_event` **with no reason** | Medium | **New** | Apply `requiresReason` (the value list at `:215` is already checked) |
| EF-10 | `shared/event-status-workflow.ts:257` | The required reason is satisfied by any `planningNotes`/`schedulingNotes`, so the structured reason column stays empty. The health report found 91 of 97 declined events with no reason | — | **Product decision** | If structured reasons are wanted (Priority 1 recommended a reason category), drop the two notes fields from the list once the form asks for the reason directly |
| EF-11 | `shared/event-status-workflow.ts:236` | `standby`/`stalled` need no reason | — | **Product decision** | `main` now asks Standby's reason inline (`StandbyDetailsSection`); `stalled` still asks nothing. Recommend, don't require |
| EF-09 | `shared/event-status-workflow.ts:154` | All transitions allowed (except into retired `rescheduled`) | — | **Product decision** | Matches the team's requirement that staff can override (e.g. new → completed). Add warnings and an override log later (Priority 3) |
| EF-20 | `PUT /:id` unresponsive branch | Marking unresponsive needs no method or next date | Low | Present | Fold into the EF-18 fix |

### 5. Volunteer, driver and recipient assignment

| ID | Where | Invalid input accepted | Sev | Status | Proposed fix |
|---|---|---|---|---|---|
| EF-21 | `PATCH /:id/drivers` `event-requests-legacy.ts:4265-4380`, body at `:4280` | Arbitrary strings, duplicates, unknown IDs and mixed ID formats in `assignedDriverIds` (only "event exists" is checked, `:4285`) | High | Present | Resolve each ID via `server/services/assignee-directory.ts`; de-duplicate; reject unknown IDs |
| **EF-29** | `PATCH /volunteers/:volunteerId` `server/routes/event-requests/volunteers.ts:128-157`, body at `:136` | `req.body` written straight to the volunteer row: **any `role`, any `status`, even a different `eventRequestId`** | High | **New** | Allow-list `status`/`notes`; validate `status` against `pending/confirmed/declined/assigned`; never accept `eventRequestId` |
| EF-12 | `shared/schema.ts:4358` (`insertEventVolunteerSchema`); used by `POST /:eventId/volunteers` `volunteers.ts:70` | `role: 'supreme-overlord'`, any `status`, malformed `volunteerEmail` | Medium | **Fixed** on `fix/save-checks` (proof flipped to assert rejection) | `role: z.enum(['driver','general'])`, `status: z.enum([...])`, `volunteerEmail` email check, in the shared schema |
| EF-22 | Drivers route (above), `PATCH /:id` auto-adjust | Assigning to a cancelled, declined or completed event; assigning more than needed | Medium | Present | Warn when the event isn't scheduled (overrides allowed) |
| EF-23 | `PATCH /:id/recipients` `event-requests-legacy.ts:4977-5031`, body at `:4980` | Unknown recipient IDs, negative or decimal allocation counts, duplicate recipients | Medium | Present | Validate IDs (`recipient:N` → `recipients`, `host:N` → `host_contacts`); `sandwichCount` as a non-negative integer; de-duplicate |
| EF-24 | `POST /signup/:eventId` `volunteer-event-hub.ts:1327`; event fetched at `:1379-1387` | Signing up for a cancelled, declined or completed event, **and for a soft-deleted event** (no `deletedAt` check) | Medium | Present (wider than before) | Reject when `deletedAt` is set or the status isn't scheduled; also require `showOnVolunteerHub` |

### 6. Completion and outcome entry

| ID | Where | Invalid input accepted | Sev | Status | Proposed fix |
|---|---|---|---|---|---|
| EF-25 | `PATCH /:id/actual-sandwich-count` `:4600`, `/:id/distribution` `:4660`, `/:id/actual-sandwiches` `:4740` | Outcomes accepted for events that aren't completed or haven't happened yet | Medium | Present | Warn (or require an override) unless status is `completed` or the event day has passed |
| EF-02 | `shared/schema.ts:3731`; `/:id/actual-sandwiches` `z.coerce.number().min(1)` `:4760-4762` (no `.int()`) | `-500`, `12.7` sandwiches | Medium | **Fixed** on `fix/save-checks` (proof flipped to assert rejection) | `z.number().int().min(0)` shared; `.int()` on the outcome schemas |
| EF-03 | `shared/schema.ts:3732-3733` | Estimate min 900, max 100 | Low | **Fixed** on `fix/save-checks` (proof flipped to assert rejection) | `min <= max` refine (as `estimatedAttendanceMin/Max` already has, with a DB `CHECK`) |
| EF-04 | `shared/schema.ts:3736-3742` | Negative attendance; adults + kids > total | Low | **Fixed** on `fix/save-checks` (proof flipped to assert rejection) | `.int().min(0)` and a breakdown ≤ total refine |
| — | `CompletedEventSection.tsx:291` "Recorded By" | **Free-text name** box writing to `actual_sandwich_count_recorded_by`, a user-ID column | Medium | Present (found in Priority 1) | Use a user picker, or store the typed name in a separate `_name` column. Required before that column gets a foreign key |
| EF-06 | `shared/schema.ts` `latitude`/`longitude` (varchar) | `'north'` / `'left'` | Low | **Fixed** on `fix/save-checks` (proof flipped to assert rejection) | Numeric with a range check |
| EF-07 | `shared/schema.ts` `socialMediaPostLink` | `'not a url'` | Low | **Fixed** on `fix/save-checks` (proof flipped to assert rejection) | `z.string().url()` |
| EF-14 | `shared/schema.ts` `driversNeeded`/`volunteersNeeded` | Negative counts | Low | **Fixed** on `fix/save-checks` (proof flipped to assert rejection) | `z.number().int().min(0)` |

---

## Proposed fixes, by stage

Based on the program manager's stage model. Rules get stricter as an event moves forward. **Staff can always override**: a missing item gives a warning and asks for a reason; it doesn't block the save.

| Stage | Required before entering | Checked on every save |
|---|---|---|
| **New** (Squarespace or manual) | Organization name. Squarespace already requires name, email, phone, organization and date; a manual entry may have just the group name | Email format if present; phone format if present; status is one of the known values |
| **In Process** | — | Sandwich estimate is a whole number ≥ 0, min ≤ max; times are `HH:MM`, end after start |
| **Scheduled** | Confirmed date (already enforced on PATCH/PUT), start time, location | Assignments resolve to real people and recipients; no duplicates |
| **Completed** | Event day has passed | Outcome counts are whole numbers ≥ 0; recorded-by is a real user; sandwich totals stay in the collections log |
| **Declined / Cancelled / Non-event** | A reason, ideally a category plus notes, on **every** path (EF-18, EF-26 to EF-28) | — |

**Recommended order of fixes:**
1. **Close the status bypasses** (EF-26, EF-27, EF-16, EF-18, EF-28): one shared "status change" check used by every path. Highest impact. This also lets the Priority 1 status `CHECK` constraint ship safely.
2. **Shared schema fixes** (EF-08, EF-01, EF-02 to EF-07, EF-12, EF-14): mostly one-line zod changes in `shared/schema.ts`, each with the matching proof test flipped to assert rejection.
3. **Assignment validation** (EF-21, EF-23, EF-29, EF-24, EF-22).
4. **Outcome gates** (EF-25, "Recorded By").
5. **Make PATCH validation real** (EF-17), after 1 and 2, so the shadow check has correct rules to enforce.

Each step is its own small PR.

---

## Proof tests

`docs/validation-audit/tests/event-forms-validation.test.ts`: 20 tests against the shared schemas and status workflow (the layers testable without a server or database). Each test **passes while the gap exists**, so when a gap is fixed its test fails and gets flipped to assert rejection.

Run:
```
npx jest --config docs/validation-audit/tests/jest.config.cjs
```
Result on `f9bdb3de2`: **20 passed, 20 total.** On `fix/save-checks`: **21 passed, 21 total**, with the tests for EF-02 to EF-08 (unknown status), EF-12 and EF-14 flipped to assert rejection, EF-03/EF-04/EF-13 end-before-start checked through `eventRequestCrossFieldIssues()`, and one new test that min = max is allowed. The suite is separate from the main suites (not in `jest.config.js` `testMatch`).

Changes from the earlier version:
- EF-09 now also asserts that the retired `rescheduled` is not a valid target.
- The config's test pattern was made relative, so it works on Windows and inside a `.worktrees/` checkout.

Findings inside route handlers (EF-15 to EF-29, except the schema ones) need a running server and database, so they are verified by reading the cited code.
