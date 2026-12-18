/**
 * migrations/20261216_app_table_foreign_keys.sql must match shared/schema.ts
 * (CLAUDE.md schema rule 1), and none of its links may block a delete the
 * app does today (no ON DELETE RESTRICT).
 */
import fs from 'node:fs';
import path from 'node:path';
import { getTableConfig, type PgTable } from 'drizzle-orm/pg-core';
import { createTableRelationsHelpers, extractTablesRelationalConfig } from 'drizzle-orm';
import * as schema from '../../shared/schema';

const MIGRATION = fs.readFileSync(
  path.join(__dirname, '..', '..', 'migrations', '20261216_app_table_foreign_keys.sql'),
  'utf8'
);

const EXPECTED: Record<string, string> = {
  'activity_attachments.activity_id': 'activities cascade',
  'activity_participants.activity_id': 'activities cascade',
  'activity_reactions.activity_id': 'activities cascade',
  'agenda_sections.compiled_agenda_id': 'compiled_agendas cascade',
  'committee_memberships.committee_id': 'committees cascade',
  'instant_message_likes.message_id': 'instant_messages cascade',
  'onboarding_progress.challenge_id': 'onboarding_challenges cascade',
  'project_comments.project_id': 'projects cascade',
  'project_documents.project_id': 'projects cascade',
  'project_tasks.project_id': 'projects cascade',
  'task_completions.task_id': 'project_tasks cascade',
  'suggestion_responses.suggestion_id': 'suggestions cascade',
  'meeting_notes.project_id': 'projects set null',
  'meeting_notes.converted_to_task_id': 'project_tasks set null',
  'team_board_items.project_id': 'projects set null',
  'messages.reply_to_message_id': 'messages set null',
  'email_messages.parent_message_id': 'email_messages set null',
};

const tablesByName = Object.fromEntries(
  Object.values(schema)
    .filter((v): v is PgTable => {
      try {
        getTableConfig(v as PgTable);
        return true;
      } catch {
        return false;
      }
    })
    .map((t) => [getTableConfig(t).name, t])
);

describe('app-table foreign keys', () => {
  it('the migration adds exactly these links, with these delete rules', () => {
    const re =
      /ALTER TABLE (\w+) ADD CONSTRAINT \w+\s+FOREIGN KEY \((\w+)\) REFERENCES (\w+)\(id\) ON DELETE (CASCADE|SET NULL|RESTRICT)/g;
    const found: Record<string, string> = {};
    for (const m of MIGRATION.matchAll(re)) found[`${m[1]}.${m[2]}`] = `${m[3]} ${m[4].toLowerCase()}`;
    expect(found).toEqual(EXPECTED);
    expect(MIGRATION).not.toMatch(/ON DELETE RESTRICT/);
  });

  it('shared/schema.ts declares the same links', () => {
    for (const [key, want] of Object.entries(EXPECTED)) {
      const [table, column] = key.split('.');
      const fk = getTableConfig(tablesByName[table]).foreignKeys.find((f) =>
        f.reference().columns.some((c) => c.name === column)
      );
      expect(fk && `${getTableConfig(fk.reference().foreignTable).name} ${fk.onDelete}`).toBe(want);
    }
  });

  it('the links the migration leaves out are still not foreign keys', () => {
    // Deleting a meeting keeps its agenda items / notes, and some screens list
    // them; any delete rule would block that delete or change what's shown.
    for (const key of [
      'agenda_items.meeting_id',
      'meeting_notes.meeting_id',
      'compiled_agendas.meeting_id',
      'project_tasks.parent_task_id',
      'team_board_items.promoted_to_task_id',
    ]) {
      const [table, column] = key.split('.');
      const fk = getTableConfig(tablesByName[table]).foreignKeys.find((f) =>
        f.reference().columns.some((c) => c.name === column)
      );
      expect(fk).toBeUndefined();
    }
  });

  it('the relations load (drizzle can build its relational config)', () => {
    const config = extractTablesRelationalConfig(schema, createTableRelationsHelpers);
    expect(Object.keys(config.tables.projects.relations).sort()).toEqual(
      ['comments', 'documents', 'meetingNotes', 'tasks', 'teamBoardItems'].sort()
    );
    expect(Object.keys(config.tables.messages.relations).sort()).toEqual(['replies', 'replyTo']);
  });
});
