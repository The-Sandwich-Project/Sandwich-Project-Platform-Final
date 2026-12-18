-- Event-domain foreign keys + status value guard.
--
-- Mirrors shared/schema.ts (CLAUDE.md schema rule 1: every FK in both places).
-- Runs on every boot until recorded in _migrations, so every step is
-- idempotent: a constraint is only added if it isn't there yet, and
-- VALIDATE on an already-valid constraint does nothing.
--
-- No data is changed here (schema rule 8). Production was checked read-only on
-- 2026-12-08: 0 orphaned values in every column below and 0 unknown statuses,
-- so every constraint is expected to validate. If an orphan appears before
-- this runs, the FK is still added and enforced for new writes (NOT VALID),
-- a WARNING is logged, and validation can be finished after cleaning the row.
--
-- Not covered here (separate PR): the *_by columns (declined_by, deleted_by,
-- ...). Rule 4 needs them renamed to *_by_id first, and the completed-event
-- "Recorded By" box writes typed names into one of them.

-- ───────────── 1. New foreign keys: child tables → event_requests ─────────────

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'event_volunteers_event_request_id_event_requests_id_fk') THEN
    ALTER TABLE event_volunteers ADD CONSTRAINT event_volunteers_event_request_id_event_requests_id_fk
      FOREIGN KEY (event_request_id) REFERENCES event_requests(id) ON DELETE CASCADE NOT VALID;
  END IF;
  BEGIN
    ALTER TABLE event_volunteers VALIDATE CONSTRAINT event_volunteers_event_request_id_event_requests_id_fk;
  EXCEPTION WHEN foreign_key_violation THEN
    RAISE WARNING 'event_volunteers.event_request_id has orphans; FK enforced for new rows only (NOT VALID)';
  END;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'event_volunteer_declines_event_request_id_event_requests_id_fk') THEN
    ALTER TABLE event_volunteer_declines ADD CONSTRAINT event_volunteer_declines_event_request_id_event_requests_id_fk
      FOREIGN KEY (event_request_id) REFERENCES event_requests(id) ON DELETE CASCADE NOT VALID;
  END IF;
  BEGIN
    ALTER TABLE event_volunteer_declines VALIDATE CONSTRAINT event_volunteer_declines_event_request_id_event_requests_id_fk;
  EXCEPTION WHEN foreign_key_violation THEN
    RAISE WARNING 'event_volunteer_declines.event_request_id has orphans; FK enforced for new rows only (NOT VALID)';
  END;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'event_reminders_event_request_id_event_requests_id_fk') THEN
    ALTER TABLE event_reminders ADD CONSTRAINT event_reminders_event_request_id_event_requests_id_fk
      FOREIGN KEY (event_request_id) REFERENCES event_requests(id) ON DELETE CASCADE NOT VALID;
  END IF;
  BEGIN
    ALTER TABLE event_reminders VALIDATE CONSTRAINT event_reminders_event_request_id_event_requests_id_fk;
  EXCEPTION WHEN foreign_key_violation THEN
    RAISE WARNING 'event_reminders.event_request_id has orphans; FK enforced for new rows only (NOT VALID)';
  END;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'event_check_in_reminders_event_request_id_event_requests_id_fk') THEN
    ALTER TABLE event_check_in_reminders ADD CONSTRAINT event_check_in_reminders_event_request_id_event_requests_id_fk
      FOREIGN KEY (event_request_id) REFERENCES event_requests(id) ON DELETE CASCADE NOT VALID;
  END IF;
  BEGIN
    ALTER TABLE event_check_in_reminders VALIDATE CONSTRAINT event_check_in_reminders_event_request_id_event_requests_id_fk;
  EXCEPTION WHEN foreign_key_violation THEN
    RAISE WARNING 'event_check_in_reminders.event_request_id has orphans; FK enforced for new rows only (NOT VALID)';
  END;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'event_reminder_snoozes_event_request_id_event_requests_id_fk') THEN
    ALTER TABLE event_reminder_snoozes ADD CONSTRAINT event_reminder_snoozes_event_request_id_event_requests_id_fk
      FOREIGN KEY (event_request_id) REFERENCES event_requests(id) ON DELETE CASCADE NOT VALID;
  END IF;
  BEGIN
    ALTER TABLE event_reminder_snoozes VALIDATE CONSTRAINT event_reminder_snoozes_event_request_id_event_requests_id_fk;
  EXCEPTION WHEN foreign_key_violation THEN
    RAISE WARNING 'event_reminder_snoozes.event_request_id has orphans; FK enforced for new rows only (NOT VALID)';
  END;
END $$;

-- Collections are the source of truth for sandwich counts: keep the
-- collection, drop only the link, if its event row is ever deleted.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'sandwich_collections_event_request_id_event_requests_id_fk') THEN
    ALTER TABLE sandwich_collections ADD CONSTRAINT sandwich_collections_event_request_id_event_requests_id_fk
      FOREIGN KEY (event_request_id) REFERENCES event_requests(id) ON DELETE SET NULL NOT VALID;
  END IF;
  BEGIN
    ALTER TABLE sandwich_collections VALIDATE CONSTRAINT sandwich_collections_event_request_id_event_requests_id_fk;
  EXCEPTION WHEN foreign_key_violation THEN
    RAISE WARNING 'sandwich_collections.event_request_id has orphans; FK enforced for new rows only (NOT VALID)';
  END;
END $$;

-- Replies whose parent comment is deleted become top-level comments.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'event_collab_comments_parent_comment_id_fk') THEN
    ALTER TABLE event_collaboration_comments ADD CONSTRAINT event_collab_comments_parent_comment_id_fk
      FOREIGN KEY (parent_comment_id) REFERENCES event_collaboration_comments(id) ON DELETE SET NULL NOT VALID;
  END IF;
  BEGIN
    ALTER TABLE event_collaboration_comments VALIDATE CONSTRAINT event_collab_comments_parent_comment_id_fk;
  EXCEPTION WHEN foreign_key_violation THEN
    RAISE WARNING 'event_collaboration_comments.parent_comment_id has orphans; FK enforced for new rows only (NOT VALID)';
  END;
END $$;

-- ───────────── 2. New foreign keys: user links → users ─────────────

-- Optional link (volunteer_name keeps who it was).
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'event_volunteers_volunteer_user_id_users_id_fk') THEN
    ALTER TABLE event_volunteers ADD CONSTRAINT event_volunteers_volunteer_user_id_users_id_fk
      FOREIGN KEY (volunteer_user_id) REFERENCES users(id) ON DELETE SET NULL NOT VALID;
  END IF;
  BEGIN
    ALTER TABLE event_volunteers VALIDATE CONSTRAINT event_volunteers_volunteer_user_id_users_id_fk;
  EXCEPTION WHEN foreign_key_violation THEN
    RAISE WARNING 'event_volunteers.volunteer_user_id has orphans; FK enforced for new rows only (NOT VALID)';
  END;
END $$;

-- A person's "can't help" mark means nothing without the person.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'event_volunteer_declines_volunteer_user_id_users_id_fk') THEN
    ALTER TABLE event_volunteer_declines ADD CONSTRAINT event_volunteer_declines_volunteer_user_id_users_id_fk
      FOREIGN KEY (volunteer_user_id) REFERENCES users(id) ON DELETE CASCADE NOT VALID;
  END IF;
  BEGIN
    ALTER TABLE event_volunteer_declines VALIDATE CONSTRAINT event_volunteer_declines_volunteer_user_id_users_id_fk;
  EXCEPTION WHEN foreign_key_violation THEN
    RAISE WARNING 'event_volunteer_declines.volunteer_user_id has orphans; FK enforced for new rows only (NOT VALID)';
  END;
END $$;

-- Optional link (assigned_to_name keeps the name).
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'event_reminders_assigned_to_user_id_users_id_fk') THEN
    ALTER TABLE event_reminders ADD CONSTRAINT event_reminders_assigned_to_user_id_users_id_fk
      FOREIGN KEY (assigned_to_user_id) REFERENCES users(id) ON DELETE SET NULL NOT VALID;
  END IF;
  BEGIN
    ALTER TABLE event_reminders VALIDATE CONSTRAINT event_reminders_assigned_to_user_id_users_id_fk;
  EXCEPTION WHEN foreign_key_violation THEN
    RAISE WARNING 'event_reminders.assigned_to_user_id has orphans; FK enforced for new rows only (NOT VALID)';
  END;
END $$;

-- Per-person alert settings and snoozes go with the person.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'event_check_in_reminders_user_id_users_id_fk') THEN
    ALTER TABLE event_check_in_reminders ADD CONSTRAINT event_check_in_reminders_user_id_users_id_fk
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE NOT VALID;
  END IF;
  BEGIN
    ALTER TABLE event_check_in_reminders VALIDATE CONSTRAINT event_check_in_reminders_user_id_users_id_fk;
  EXCEPTION WHEN foreign_key_violation THEN
    RAISE WARNING 'event_check_in_reminders.user_id has orphans; FK enforced for new rows only (NOT VALID)';
  END;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'event_reminder_snoozes_user_id_users_id_fk') THEN
    ALTER TABLE event_reminder_snoozes ADD CONSTRAINT event_reminder_snoozes_user_id_users_id_fk
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE NOT VALID;
  END IF;
  BEGIN
    ALTER TABLE event_reminder_snoozes VALIDATE CONSTRAINT event_reminder_snoozes_user_id_users_id_fk;
  EXCEPTION WHEN foreign_key_violation THEN
    RAISE WARNING 'event_reminder_snoozes.user_id has orphans; FK enforced for new rows only (NOT VALID)';
  END;
END $$;

-- ───────────── 3. Existing foreign keys: make the delete rule explicit ─────────────
-- These four had no ON DELETE (NO ACTION). Each is re-created only while its
-- rule is still NO ACTION ('a'), so a second run does nothing. The existing
-- rows already satisfy them, so re-validating cannot fail.

-- Comments, post-event notes and edit history are history: RESTRICT
-- (behaves like NO ACTION; deactivate users instead of deleting them).
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'event_collaboration_comments_user_id_users_id_fk' AND confdeltype = 'a') THEN
    ALTER TABLE event_collaboration_comments DROP CONSTRAINT event_collaboration_comments_user_id_users_id_fk;
    ALTER TABLE event_collaboration_comments ADD CONSTRAINT event_collaboration_comments_user_id_users_id_fk
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE RESTRICT;
  END IF;
END $$;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'event_post_event_notes_user_id_fkey' AND confdeltype = 'a') THEN
    ALTER TABLE event_post_event_notes DROP CONSTRAINT event_post_event_notes_user_id_fkey;
    ALTER TABLE event_post_event_notes ADD CONSTRAINT event_post_event_notes_user_id_fkey
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE RESTRICT;
  END IF;
END $$;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'event_edit_revisions_changed_by_users_id_fk' AND confdeltype = 'a') THEN
    ALTER TABLE event_edit_revisions DROP CONSTRAINT event_edit_revisions_changed_by_users_id_fk;
    ALTER TABLE event_edit_revisions ADD CONSTRAINT event_edit_revisions_changed_by_users_id_fk
      FOREIGN KEY (changed_by) REFERENCES users(id) ON DELETE RESTRICT;
  END IF;
END $$;

-- Edit locks expire after minutes; a leftover one must not block deleting a user.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'event_field_locks_locked_by_users_id_fk' AND confdeltype = 'a') THEN
    ALTER TABLE event_field_locks DROP CONSTRAINT event_field_locks_locked_by_users_id_fk;
    ALTER TABLE event_field_locks ADD CONSTRAINT event_field_locks_locked_by_users_id_fk
      FOREIGN KEY (locked_by) REFERENCES users(id) ON DELETE CASCADE;
  END IF;
END $$;

-- ───────────── 4. Status values ─────────────
-- Limits which VALUES status can hold (the list in shared/event-status-workflow.ts
-- EVENT_STATUSES), not which TRANSITIONS happen: any status -> any status,
-- e.g. new -> completed, is still allowed.
-- Added only when every row already passes. If some row doesn't, the check is
-- skipped with a WARNING instead of being added NOT VALID, because a NOT VALID
-- CHECK would make that row impossible to edit until its status was fixed.
-- Fix such rows with `npm run statuses:reconcile`, then add the check in a
-- new migration.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'event_requests_status_check') THEN
    IF EXISTS (
      SELECT 1 FROM event_requests
      WHERE status NOT IN ('new', 'in_process', 'scheduled', 'rescheduled', 'completed',
                           'declined', 'cancelled', 'non_event', 'standby', 'stalled')
    ) THEN
      RAISE WARNING 'event_requests has unknown status values; event_requests_status_check NOT added (run npm run statuses:reconcile)';
    ELSE
      ALTER TABLE event_requests ADD CONSTRAINT event_requests_status_check
        CHECK (status IN ('new', 'in_process', 'scheduled', 'rescheduled', 'completed',
                          'declined', 'cancelled', 'non_event', 'standby', 'stalled'));
    END IF;
  END IF;
END $$;
