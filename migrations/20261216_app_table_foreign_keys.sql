-- Foreign keys for project, meeting, messaging, activity, onboarding and
-- suggestion tables.
--
-- Mirrors shared/schema.ts (CLAUDE.md schema rule 1: every FK in both places).
-- Runs on every boot until recorded in _migrations, so every step is
-- idempotent: a constraint is only added if it isn't there yet, and VALIDATE
-- on an already-valid constraint does nothing. No data is changed here.
--
-- Chosen so nothing the app does today is blocked:
--   * Nothing here blocks a delete (no restrict rule). CASCADE only where the app already deletes the
--     child rows itself (deleteProject removes a project's tasks, comments,
--     documents; deleteSuggestion removes its responses) or where nothing can
--     show the child once its parent is gone (likes, memberships, sections,
--     completions, activity children). SET NULL for optional pointers.
--   * Left out on purpose: agenda_items / meeting_notes / compiled_agendas ->
--     meetings (deleting a meeting keeps them and some screens still list
--     them), project_tasks.parent_task_id (subtasks), team_board_items.
--     promoted_to_task_id, activities' own thread links. Any ON DELETE choice
--     there would block a delete or change what's shown.
--
-- Production was checked read-only on 2026-12-16: column types match, and the
-- only existing orphans are in meeting_notes.project_id (6 notes whose project
-- was deleted before deleteProject removed notes). Those keep their value: the
-- FK is added NOT VALID, enforced for new writes, and validation is skipped
-- with a WARNING while orphans remain. Everything else validates.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'activity_attachments_activity_id_activities_id_fk') THEN
    ALTER TABLE activity_attachments ADD CONSTRAINT activity_attachments_activity_id_activities_id_fk
      FOREIGN KEY (activity_id) REFERENCES activities(id) ON DELETE CASCADE NOT VALID;
  END IF;
  BEGIN
    ALTER TABLE activity_attachments VALIDATE CONSTRAINT activity_attachments_activity_id_activities_id_fk;
  EXCEPTION WHEN foreign_key_violation THEN
    RAISE WARNING 'activity_attachments.activity_id has orphans; FK enforced for new rows only (NOT VALID)';
  END;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'activity_participants_activity_id_activities_id_fk') THEN
    ALTER TABLE activity_participants ADD CONSTRAINT activity_participants_activity_id_activities_id_fk
      FOREIGN KEY (activity_id) REFERENCES activities(id) ON DELETE CASCADE NOT VALID;
  END IF;
  BEGIN
    ALTER TABLE activity_participants VALIDATE CONSTRAINT activity_participants_activity_id_activities_id_fk;
  EXCEPTION WHEN foreign_key_violation THEN
    RAISE WARNING 'activity_participants.activity_id has orphans; FK enforced for new rows only (NOT VALID)';
  END;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'activity_reactions_activity_id_activities_id_fk') THEN
    ALTER TABLE activity_reactions ADD CONSTRAINT activity_reactions_activity_id_activities_id_fk
      FOREIGN KEY (activity_id) REFERENCES activities(id) ON DELETE CASCADE NOT VALID;
  END IF;
  BEGIN
    ALTER TABLE activity_reactions VALIDATE CONSTRAINT activity_reactions_activity_id_activities_id_fk;
  EXCEPTION WHEN foreign_key_violation THEN
    RAISE WARNING 'activity_reactions.activity_id has orphans; FK enforced for new rows only (NOT VALID)';
  END;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'agenda_sections_compiled_agenda_id_compiled_agendas_id_fk') THEN
    ALTER TABLE agenda_sections ADD CONSTRAINT agenda_sections_compiled_agenda_id_compiled_agendas_id_fk
      FOREIGN KEY (compiled_agenda_id) REFERENCES compiled_agendas(id) ON DELETE CASCADE NOT VALID;
  END IF;
  BEGIN
    ALTER TABLE agenda_sections VALIDATE CONSTRAINT agenda_sections_compiled_agenda_id_compiled_agendas_id_fk;
  EXCEPTION WHEN foreign_key_violation THEN
    RAISE WARNING 'agenda_sections.compiled_agenda_id has orphans; FK enforced for new rows only (NOT VALID)';
  END;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'committee_memberships_committee_id_committees_id_fk') THEN
    ALTER TABLE committee_memberships ADD CONSTRAINT committee_memberships_committee_id_committees_id_fk
      FOREIGN KEY (committee_id) REFERENCES committees(id) ON DELETE CASCADE NOT VALID;
  END IF;
  BEGIN
    ALTER TABLE committee_memberships VALIDATE CONSTRAINT committee_memberships_committee_id_committees_id_fk;
  EXCEPTION WHEN foreign_key_violation THEN
    RAISE WARNING 'committee_memberships.committee_id has orphans; FK enforced for new rows only (NOT VALID)';
  END;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'instant_message_likes_message_id_instant_messages_id_fk') THEN
    ALTER TABLE instant_message_likes ADD CONSTRAINT instant_message_likes_message_id_instant_messages_id_fk
      FOREIGN KEY (message_id) REFERENCES instant_messages(id) ON DELETE CASCADE NOT VALID;
  END IF;
  BEGIN
    ALTER TABLE instant_message_likes VALIDATE CONSTRAINT instant_message_likes_message_id_instant_messages_id_fk;
  EXCEPTION WHEN foreign_key_violation THEN
    RAISE WARNING 'instant_message_likes.message_id has orphans; FK enforced for new rows only (NOT VALID)';
  END;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'onboarding_progress_challenge_id_onboarding_challenges_id_fk') THEN
    ALTER TABLE onboarding_progress ADD CONSTRAINT onboarding_progress_challenge_id_onboarding_challenges_id_fk
      FOREIGN KEY (challenge_id) REFERENCES onboarding_challenges(id) ON DELETE CASCADE NOT VALID;
  END IF;
  BEGIN
    ALTER TABLE onboarding_progress VALIDATE CONSTRAINT onboarding_progress_challenge_id_onboarding_challenges_id_fk;
  EXCEPTION WHEN foreign_key_violation THEN
    RAISE WARNING 'onboarding_progress.challenge_id has orphans; FK enforced for new rows only (NOT VALID)';
  END;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'project_comments_project_id_projects_id_fk') THEN
    ALTER TABLE project_comments ADD CONSTRAINT project_comments_project_id_projects_id_fk
      FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE NOT VALID;
  END IF;
  BEGIN
    ALTER TABLE project_comments VALIDATE CONSTRAINT project_comments_project_id_projects_id_fk;
  EXCEPTION WHEN foreign_key_violation THEN
    RAISE WARNING 'project_comments.project_id has orphans; FK enforced for new rows only (NOT VALID)';
  END;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'project_documents_project_id_projects_id_fk') THEN
    ALTER TABLE project_documents ADD CONSTRAINT project_documents_project_id_projects_id_fk
      FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE NOT VALID;
  END IF;
  BEGIN
    ALTER TABLE project_documents VALIDATE CONSTRAINT project_documents_project_id_projects_id_fk;
  EXCEPTION WHEN foreign_key_violation THEN
    RAISE WARNING 'project_documents.project_id has orphans; FK enforced for new rows only (NOT VALID)';
  END;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'project_tasks_project_id_projects_id_fk') THEN
    ALTER TABLE project_tasks ADD CONSTRAINT project_tasks_project_id_projects_id_fk
      FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE NOT VALID;
  END IF;
  BEGIN
    ALTER TABLE project_tasks VALIDATE CONSTRAINT project_tasks_project_id_projects_id_fk;
  EXCEPTION WHEN foreign_key_violation THEN
    RAISE WARNING 'project_tasks.project_id has orphans; FK enforced for new rows only (NOT VALID)';
  END;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'task_completions_task_id_project_tasks_id_fk') THEN
    ALTER TABLE task_completions ADD CONSTRAINT task_completions_task_id_project_tasks_id_fk
      FOREIGN KEY (task_id) REFERENCES project_tasks(id) ON DELETE CASCADE NOT VALID;
  END IF;
  BEGIN
    ALTER TABLE task_completions VALIDATE CONSTRAINT task_completions_task_id_project_tasks_id_fk;
  EXCEPTION WHEN foreign_key_violation THEN
    RAISE WARNING 'task_completions.task_id has orphans; FK enforced for new rows only (NOT VALID)';
  END;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'suggestion_responses_suggestion_id_suggestions_id_fk') THEN
    ALTER TABLE suggestion_responses ADD CONSTRAINT suggestion_responses_suggestion_id_suggestions_id_fk
      FOREIGN KEY (suggestion_id) REFERENCES suggestions(id) ON DELETE CASCADE NOT VALID;
  END IF;
  BEGIN
    ALTER TABLE suggestion_responses VALIDATE CONSTRAINT suggestion_responses_suggestion_id_suggestions_id_fk;
  EXCEPTION WHEN foreign_key_violation THEN
    RAISE WARNING 'suggestion_responses.suggestion_id has orphans; FK enforced for new rows only (NOT VALID)';
  END;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'meeting_notes_project_id_projects_id_fk') THEN
    ALTER TABLE meeting_notes ADD CONSTRAINT meeting_notes_project_id_projects_id_fk
      FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE SET NULL NOT VALID;
  END IF;
  BEGIN
    ALTER TABLE meeting_notes VALIDATE CONSTRAINT meeting_notes_project_id_projects_id_fk;
  EXCEPTION WHEN foreign_key_violation THEN
    RAISE WARNING 'meeting_notes.project_id has orphans; FK enforced for new rows only (NOT VALID)';
  END;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'meeting_notes_converted_to_task_id_project_tasks_id_fk') THEN
    ALTER TABLE meeting_notes ADD CONSTRAINT meeting_notes_converted_to_task_id_project_tasks_id_fk
      FOREIGN KEY (converted_to_task_id) REFERENCES project_tasks(id) ON DELETE SET NULL NOT VALID;
  END IF;
  BEGIN
    ALTER TABLE meeting_notes VALIDATE CONSTRAINT meeting_notes_converted_to_task_id_project_tasks_id_fk;
  EXCEPTION WHEN foreign_key_violation THEN
    RAISE WARNING 'meeting_notes.converted_to_task_id has orphans; FK enforced for new rows only (NOT VALID)';
  END;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'team_board_items_project_id_projects_id_fk') THEN
    ALTER TABLE team_board_items ADD CONSTRAINT team_board_items_project_id_projects_id_fk
      FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE SET NULL NOT VALID;
  END IF;
  BEGIN
    ALTER TABLE team_board_items VALIDATE CONSTRAINT team_board_items_project_id_projects_id_fk;
  EXCEPTION WHEN foreign_key_violation THEN
    RAISE WARNING 'team_board_items.project_id has orphans; FK enforced for new rows only (NOT VALID)';
  END;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'messages_reply_to_message_id_messages_id_fk') THEN
    ALTER TABLE messages ADD CONSTRAINT messages_reply_to_message_id_messages_id_fk
      FOREIGN KEY (reply_to_message_id) REFERENCES messages(id) ON DELETE SET NULL NOT VALID;
  END IF;
  BEGIN
    ALTER TABLE messages VALIDATE CONSTRAINT messages_reply_to_message_id_messages_id_fk;
  EXCEPTION WHEN foreign_key_violation THEN
    RAISE WARNING 'messages.reply_to_message_id has orphans; FK enforced for new rows only (NOT VALID)';
  END;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'email_messages_parent_message_id_email_messages_id_fk') THEN
    ALTER TABLE email_messages ADD CONSTRAINT email_messages_parent_message_id_email_messages_id_fk
      FOREIGN KEY (parent_message_id) REFERENCES email_messages(id) ON DELETE SET NULL NOT VALID;
  END IF;
  BEGIN
    ALTER TABLE email_messages VALIDATE CONSTRAINT email_messages_parent_message_id_email_messages_id_fk;
  EXCEPTION WHEN foreign_key_violation THEN
    RAISE WARNING 'email_messages.parent_message_id has orphans; FK enforced for new rows only (NOT VALID)';
  END;
END $$;
