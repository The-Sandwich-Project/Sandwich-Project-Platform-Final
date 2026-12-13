# Who is assigned to an event: where it's stored, and the plan to make it one place

An event's people (drivers, speakers, volunteers, van driver) and recipients
are stored in **three different ways at once**. Pages read different ones, so
they can disagree about who is on an event.

## The three stores

| Store | Where | Written by | Holds |
|---|---|---|---|
| ID arrays on the event | `event_requests.assigned_driver_ids`, `tentative_driver_ids`, `assigned_speaker_ids`, `tentative_speaker_ids`, `assigned_volunteer_ids`, `tentative_volunteer_ids`, `assigned_recipient_ids`, plus `assigned_van_driver_id` / `custom_van_driver_name` | the event card's assign dialogs (`PATCH /:id/drivers`, `/:id/recipients`, the main `PATCH /:id`), Volunteer Hub approvals | Text IDs in mixed formats: a user ID, `user_…`, `volunteer-…`, `driver-…`, `host-contact-…`, a bare number, or a typed name. No foreign key is possible on an array |
| JSON detail maps on the event | `driver_details`, `speaker_details`, `volunteer_details` (keyed by the same IDs) | the same routes; `/:id/drivers` rebuilds `driver_details` from the array | Per-person extras (pickup notes, names). Can drift from the array when another path edits one but not the other |
| Rows in `event_volunteers` | one row per person per event, with `role` and `status` (`pending` / `confirmed` / `declined` / `assigned`) | Volunteer Hub sign-ups and `POST /:eventId/volunteers` | The only store with real foreign keys (to `event_requests` and `users`, added in the event foreign-keys PR) and a status per person |

Recipients have their own pair: `assigned_recipient_ids` (IDs like
`recipient:12` or `host:4`, and older bare numbers) and `recipient_allocations`
(JSON: sandwich count per recipient).

## Problems this causes

Production figures are from read-only queries during the database-health review.

- **Mixed ID formats and dangling IDs.** About 640 IDs sit in the arrays,
  in several formats; some point to users or volunteers that no longer exist.
  Nothing can enforce them, because arrays can't have foreign keys.
- **Ambiguous recipient IDs.** A bare `12` could be recipient 12 or host
  contact 12; 5 IDs in use match both tables.
- **Two places say who is coming.** A hub sign-up is an `event_volunteers` row,
  and once approved it's also copied into the arrays. Pending sign-ups (3 at
  the time of the review) are only in `event_volunteers`, as expected, but any
  page that reads only the arrays won't see them. Only 6 rows exist in
  `event_volunteers` in total, so nearly all assignments live only in the arrays.
- **No status per person in the arrays.** "Tentative" is a second array, so
  the same person can be in both lists.

## Fixed in this PR (input checks)

| Audit ID | Route | Before | Now |
|---|---|---|---|
| EF-21 | `PATCH /api/event-requests/:id/drivers` | Lists saved as sent: duplicates, blank IDs, padded IDs; a text value instead of a list crashed the route with a 500 server error | IDs trimmed, blanks and duplicates removed; a non-list is a 400 |
| EF-23 | `PATCH /api/event-requests/:id/recipients` | Any allocation saved: negative or fractional sandwich counts, no recipient, the same recipient twice | Recipient IDs cleaned like drivers; each allocation needs a recipient and a whole count ≥ 0; the same recipient (and sandwich type) twice is a 400 |
| EF-24 | `POST /api/volunteer-hub/signup/:eventId` | Sign-ups accepted for deleted, cancelled, declined or unscheduled events | Deleted: 404. Self sign-up: only scheduled events shown on the hub. Coordinators: scheduled, or completed (to record who helped). Otherwise 409 |
| EF-29 | `PATCH /api/event-requests/volunteers/:volunteerId` | Request body written straight to the row: any role, any status, even a different event | Only `status` (one of the four) and `notes`; anything else is a 400. No page calls this route today |

All of these are in `server/utils/assignment-input.ts`.

Not done here: checking that each ID belongs to a real person (EF-21's last
step). With the current mixed formats, resolving every ID would refuse some
assignments staff make today; it belongs with the change below.

## Recommendation: one `event_assignments` table

Replace the arrays and detail maps with one table, one row per person (or
recipient) per event:

- `event_request_id` → `event_requests` (cascade)
- `role`: `driver` / `van_driver` / `speaker` / `volunteer`, with a CHECK
- `person_id` → the people table planned in `docs/data-model.md` section 1
  (restrict), or a `custom_name` for someone typed in who isn't in the system
- `status`: `tentative` / `confirmed` / `declined`, with a CHECK
- `details` (the per-person notes now in the JSON maps)
- unique on (event, role, person)

Recipients get their own table (`event_recipient_allocations`: event,
recipient → `recipients`, sandwich count ≥ 0 CHECK, unique per event and
recipient and type).

`event_volunteers` becomes the hub's sign-up queue, and an approved sign-up
becomes an `event_assignments` row.

Suggested order:
1. Create the tables, and write to both old and new on every save.
2. A backfill script (`--dry-run`) maps every existing array ID to a person, and lists the IDs it can't map for staff to resolve.
3. Move readers over, starting with `getDriverCoverage()` in `shared/driver-coverage.ts`, which most pages already share.
4. Stop writing the arrays; drop them later.

This depends on the people/places rebuild in `docs/data-model.md`, so it
should be planned with it, not before.

## Tests

`tests/unit/assignment-input.test.ts`: the input rules, plus route tests for
the drivers, recipients, volunteer-update and hub sign-up endpoints.
