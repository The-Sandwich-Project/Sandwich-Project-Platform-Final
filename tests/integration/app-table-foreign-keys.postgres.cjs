// Runs migrations/20261216_app_table_foreign_keys.sql on a real Postgres (PGlite)
// and checks it blocks nothing the app does today.
// npm run test:app-table-foreign-keys
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { test } = require('node:test');
const { PGlite } = require('@electric-sql/pglite');

const SQL = readFileSync('migrations/20261216_app_table_foreign_keys.sql', 'utf8');

test('app-table foreign keys: idempotent, keep old orphans, block nothing', async () => {
  const pg = new PGlite();
  const warnings = [];
  try {
    await pg.exec(`
      CREATE TABLE activities (id varchar PRIMARY KEY);
      CREATE TABLE activity_attachments (id serial PRIMARY KEY, activity_id varchar NOT NULL);
      CREATE TABLE activity_participants (id serial PRIMARY KEY, activity_id varchar NOT NULL);
      CREATE TABLE activity_reactions (id serial PRIMARY KEY, activity_id varchar NOT NULL);
      CREATE TABLE compiled_agendas (id serial PRIMARY KEY);
      CREATE TABLE agenda_sections (id serial PRIMARY KEY, compiled_agenda_id integer NOT NULL);
      CREATE TABLE committees (id serial PRIMARY KEY);
      CREATE TABLE committee_memberships (id serial PRIMARY KEY, committee_id integer NOT NULL);
      CREATE TABLE instant_messages (id serial PRIMARY KEY);
      CREATE TABLE instant_message_likes (id serial PRIMARY KEY, message_id integer NOT NULL);
      CREATE TABLE onboarding_challenges (id serial PRIMARY KEY);
      CREATE TABLE onboarding_progress (id serial PRIMARY KEY, challenge_id integer NOT NULL);
      CREATE TABLE projects (id serial PRIMARY KEY);
      CREATE TABLE project_comments (id serial PRIMARY KEY, project_id integer NOT NULL);
      CREATE TABLE project_documents (id serial PRIMARY KEY, project_id integer NOT NULL);
      CREATE TABLE project_tasks (id serial PRIMARY KEY, project_id integer, title text);
      CREATE TABLE task_completions (id serial PRIMARY KEY, task_id integer NOT NULL);
      CREATE TABLE suggestions (id serial PRIMARY KEY);
      CREATE TABLE suggestion_responses (id serial PRIMARY KEY, suggestion_id integer NOT NULL);
      CREATE TABLE meetings (id serial PRIMARY KEY);
      CREATE TABLE meeting_notes (id serial PRIMARY KEY, meeting_id integer NOT NULL, project_id integer,
                                  converted_to_task_id integer, content text);
      CREATE TABLE team_board_items (id serial PRIMARY KEY, project_id integer);
      CREATE TABLE messages (id serial PRIMARY KEY, reply_to_message_id integer);
      CREATE TABLE email_messages (id serial PRIMARY KEY, parent_message_id integer);
      CREATE TABLE agenda_items (id serial PRIMARY KEY, meeting_id integer NOT NULL);

      INSERT INTO projects (id) VALUES (1), (2);
      INSERT INTO project_tasks (id, project_id, title) VALUES (10, 1, 'a'), (11, 1, 'b'), (12, NULL, 'standalone');
      INSERT INTO project_comments (project_id) VALUES (1);
      INSERT INTO task_completions (task_id) VALUES (10);
      INSERT INTO meetings (id) VALUES (5);
      -- like production: a note whose project was deleted long ago, and an agenda item whose meeting was
      INSERT INTO meeting_notes (id, meeting_id, project_id, converted_to_task_id, content) VALUES
        (100, 5, 999, NULL, 'orphan'), (101, 5, 2, 11, 'linked');
      INSERT INTO agenda_items (meeting_id) VALUES (777);
      INSERT INTO team_board_items (id, project_id) VALUES (50, 2);
      INSERT INTO messages (id, reply_to_message_id) VALUES (1, NULL), (2, 1);
      INSERT INTO email_messages (id, parent_message_id) VALUES (1, NULL), (2, 1);
    `);

    // Run twice: the second run changes nothing and doesn't fail.
    for (let run = 0; run < 2; run++) {
      const res = await pg.exec(SQL);
      void res;
    }
    const fks = (await pg.query(
      `SELECT conname, convalidated FROM pg_constraint WHERE contype = 'f' ORDER BY conname`,
    )).rows;
    assert.equal(fks.length, 17);
    const notValidated = fks.filter((r) => !r.convalidated).map((r) => r.conname);
    // Only the link with an existing orphan is left unvalidated.
    assert.deepEqual(notValidated, ['meeting_notes_project_id_projects_id_fk']);

    // The old orphan note keeps its value and can still be edited.
    await pg.exec(`UPDATE meeting_notes SET content = 'edited' WHERE id = 100`);
    assert.equal((await pg.query(`SELECT project_id FROM meeting_notes WHERE id = 100`)).rows[0].project_id, 999);

    // Deleting a meeting is still allowed and keeps its notes and agenda items (no link there).
    await pg.exec(`DELETE FROM meetings WHERE id = 5`);
    assert.equal((await pg.query(`SELECT count(*)::int n FROM meeting_notes`)).rows[0].n, 2);

    // Deleting a task: completions go with it, a note converted from it keeps the note.
    await pg.exec(`DELETE FROM project_tasks WHERE id = 10`);
    assert.equal((await pg.query(`SELECT count(*)::int n FROM task_completions`)).rows[0].n, 0);
    await pg.exec(`DELETE FROM project_tasks WHERE id = 11`);
    assert.equal((await pg.query(`SELECT converted_to_task_id FROM meeting_notes WHERE id = 101`)).rows[0].converted_to_task_id, null);

    // Deleting a project (what deleteProject / archiving does) is never blocked.
    await pg.exec(`DELETE FROM projects WHERE id = 1`);
    assert.equal((await pg.query(`SELECT count(*)::int n FROM project_comments`)).rows[0].n, 0);
    assert.deepEqual((await pg.query(`SELECT id FROM project_tasks ORDER BY id`)).rows.map((r) => r.id), [12]);
    await pg.exec(`DELETE FROM projects WHERE id = 2`);
    assert.equal((await pg.query(`SELECT project_id FROM team_board_items WHERE id = 50`)).rows[0].project_id, null);
    assert.equal((await pg.query(`SELECT project_id FROM meeting_notes WHERE id = 101`)).rows[0].project_id, null);

    // Deleting a message keeps its replies; they just lose the pointer.
    await pg.exec(`DELETE FROM messages WHERE id = 1; DELETE FROM email_messages WHERE id = 1;`);
    assert.equal((await pg.query(`SELECT reply_to_message_id FROM messages WHERE id = 2`)).rows[0].reply_to_message_id, null);
    assert.equal((await pg.query(`SELECT parent_message_id FROM email_messages WHERE id = 2`)).rows[0].parent_message_id, null);

    // A NEW row pointing at something that doesn't exist is refused.
    await assert.rejects(pg.exec(`INSERT INTO project_comments (project_id) VALUES (12345)`), /foreign key/);
    void warnings;
  } finally {
    await pg.close();
  }
});
