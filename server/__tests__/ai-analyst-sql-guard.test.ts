import {
  guardAnalystSql,
  MAX_ANALYST_QUERY_ROWS,
} from '../services/ai-analyst-sql-guard';
import { safeTextDateSql } from '../services/ai-analyst-query-runner';

describe('AI Analyst SQL guard', () => {
  it('allows a full-history aggregation against an approved relation', () => {
    const result = guardAnalystSql(`
      SELECT DATE_TRUNC('month', collection_date::date) AS month,
             SUM(individual_sandwiches) AS sandwiches
      FROM analyst_collections
      GROUP BY 1
      ORDER BY 1
    `);

    expect(result).toMatchObject({
      ok: true,
      relations: ['analyst_collections'],
      limitApplied: true,
    });
    if (result.ok)
      expect(result.sql).toContain(`LIMIT ${MAX_ANALYST_QUERY_ROWS}`);
  });

  it('allows a query CTE while still requiring an approved relation', () => {
    const result = guardAnalystSql(`
      WITH completed AS (
        SELECT * FROM analyst_events WHERE status = 'completed'
      )
      SELECT organization_category, COUNT(*) FROM completed GROUP BY 1
    `);

    expect(result).toMatchObject({ ok: true, relations: ['analyst_events'] });
  });

  it('rejects raw tables, mutation commands, and multiple statements', () => {
    expect(guardAnalystSql('SELECT * FROM event_requests')).toMatchObject({
      ok: false,
    });
    expect(
      guardAnalystSql(
        'SELECT * FROM analyst_events; DELETE FROM event_requests'
      )
    ).toMatchObject({ ok: false });
    expect(
      guardAnalystSql('SELECT pg_sleep(10) FROM analyst_collections')
    ).toMatchObject({ ok: false });
    expect(
      guardAnalystSql(
        'SELECT * FROM analyst_events, event_requests WHERE analyst_events.id = event_requests.id'
      )
    ).toMatchObject({ ok: false });
    expect(
      guardAnalystSql(
        'SELECT * FROM analyst_events ae, event_requests er WHERE ae.id = er.id'
      )
    ).toMatchObject({ ok: false });
    expect(
      guardAnalystSql(
        'SELECT * FROM analyst_events ae JOIN event_requests er ON ae.id = er.id'
      )
    ).toMatchObject({ ok: false });
    expect(
      guardAnalystSql(
        "SELECT query_to_xml('SELECT password FROM users', true, true, '') FROM analyst_events"
      )
    ).toMatchObject({ ok: false });
    expect(
      guardAnalystSql(
        "SELECT nextval('event_requests_id_seq') FROM analyst_events"
      )
    ).toMatchObject({ ok: false });
    expect(
      guardAnalystSql('SELECT * INTO analyst_copy FROM analyst_events')
    ).toMatchObject({ ok: false });
    expect(
      guardAnalystSql('SELECT * FROM analyst_events FOR UPDATE')
    ).toMatchObject({ ok: false });
    expect(
      guardAnalystSql(
        'SELECT * FROM analyst_events WHERE id IN (WITH RECURSIVE chain AS (SELECT 1) SELECT * FROM chain)'
      )
    ).toMatchObject({ ok: false });
  });

  it('does not mistake keywords in string literals for mutations', () => {
    expect(
      guardAnalystSql(
        "SELECT * FROM analyst_events WHERE status = 'deleted' LIMIT 10"
      )
    ).toMatchObject({ ok: true, limitApplied: true });
  });

  it('always wraps model limits in the hard row cap', () => {
    const result = guardAnalystSql('SELECT * FROM analyst_events LIMIT 100000');
    expect(result).toMatchObject({ ok: true, limitApplied: true });
    if (result.ok) {
      expect(result.sql).toContain(`LIMIT ${MAX_ANALYST_QUERY_ROWS}`);
      expect(result.sql).toContain('LIMIT 100000');
    }
  });

  it('allows FROM/IN used as function arguments (EXTRACT, SUBSTRING, TRIM, POSITION)', () => {
    for (const sql of [
      'SELECT SUM(individual_sandwiches) FROM analyst_collections WHERE EXTRACT(YEAR FROM collection_date) = 2026',
      'SELECT SUBSTRING(host_name FROM 1 FOR 3) FROM analyst_collections',
      "SELECT TRIM(BOTH ' ' FROM host_name) FROM analyst_collections",
      "SELECT POSITION('a' IN host_name) FROM analyst_collections",
      'SELECT EXTRACT(MONTH FROM effective_event_date), COUNT(*) FROM analyst_events GROUP BY 1',
    ]) {
      expect(guardAnalystSql(sql)).toMatchObject({ ok: true });
    }
  });

  it('still catches tables hidden inside function arguments', () => {
    expect(
      guardAnalystSql(
        'SELECT SUBSTRING((SELECT email FROM users LIMIT 1) FROM 1 FOR 3) FROM analyst_events'
      )
    ).toMatchObject({ ok: false, error: expect.stringContaining('users') });
    expect(
      guardAnalystSql(
        'SELECT EXTRACT(YEAR FROM (SELECT MAX(created_at) FROM sessions)) FROM analyst_events'
      )
    ).toMatchObject({ ok: false, error: expect.stringContaining('sessions') });
  });

  it('allows common date functions used for month-over-month and YTD trends', () => {
    for (const sql of [
      "SELECT COUNT(*) FROM analyst_collections WHERE collection_date >= now() - INTERVAL '30 days'",
      'SELECT COUNT(*) FROM analyst_collections WHERE collection_date >= make_date(2026, 1, 1)',
      "SELECT m, COUNT(c.id) FROM generate_series(make_date(2026,1,1), CURRENT_DATE, INTERVAL '1 month') AS m LEFT JOIN analyst_collections c ON date_trunc('month', c.collection_date) = m GROUP BY m",
    ]) {
      expect(guardAnalystSql(sql)).toMatchObject({ ok: true });
    }
  });

  it('lists the allowed functions when it rejects one', () => {
    const result = guardAnalystSql(
      'SELECT md5(host_name) FROM analyst_collections'
    );
    expect(result).toMatchObject({ ok: false });
    if (!result.ok) expect(result.error).toContain('date_trunc');
  });

  it('allows ordered-set aggregates with WITHIN GROUP', () => {
    for (const sql of [
      'SELECT mode() WITHIN GROUP (ORDER BY individual_sandwiches) FROM analyst_collections',
      'SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY individual_sandwiches) FROM analyst_collections',
    ]) {
      expect(guardAnalystSql(sql)).toMatchObject({ ok: true });
    }
  });
});

describe('safeTextDateSql (analyst collection_date)', () => {
  const sql = safeTextDateSql('sc.collection_date');

  it('rejects year 0000 before make_date can run', () => {
    // make_date(0, m, d) throws in PostgreSQL, so the year check must come first.
    expect(sql).toMatch(/SUBSTRING\(sc\.collection_date, 1, 4\)::integer >= 1/);
    expect(sql.indexOf('>= 1')).toBeLessThan(sql.indexOf('make_date('));
  });

  it('nests the checks so no cast runs before the format check passes', () => {
    const formatCheck = sql.indexOf("~ '^\\d{4}-\\d{2}-\\d{2}$'");
    const firstCast = sql.indexOf('::integer');
    expect(formatCheck).toBeGreaterThan(-1);
    expect(formatCheck).toBeLessThan(firstCast);
    // Three nested CASEs: format -> year/month -> day; never one flat AND chain.
    expect(sql.match(/\bCASE WHEN\b/g)).toHaveLength(3);
    expect(sql.match(/\bEND\b/g)).toHaveLength(3);
    expect(sql.trim().endsWith('END')).toBe(true);
  });

  it('only casts to date in the innermost branch', () => {
    expect(sql.indexOf('sc.collection_date::date')).toBeGreaterThan(
      sql.indexOf('make_date(')
    );
  });
  it('does not mistake SQL keywords before "(" for function calls', () => {
    const queries = [
      'SELECT id FROM analyst_events WHERE id > 1 AND (id < 5 OR id = 7)',
      'SELECT id FROM analyst_events WHERE NOT (id > 5)',
      "SELECT SUM(CASE WHEN jsonb_typeof(group_collections) = 'array' THEN (SELECT SUM((g->>'count')::numeric) FROM jsonb_array_elements(group_collections) g) ELSE (group1_count + group2_count) END) FROM analyst_collections",
      "SELECT c.id, x.s FROM analyst_collections c CROSS JOIN LATERAL (SELECT SUM((g->>'count')::numeric) AS s FROM jsonb_array_elements(c.group_collections) g) x",
      "SELECT id FROM analyst_events WHERE status = ANY(ARRAY['completed', 'scheduled'])",
      'SELECT e.id FROM analyst_events e JOIN analyst_collections c USING (id)',
      'SELECT id FROM analyst_events UNION ALL (SELECT id FROM analyst_collections)',
      'SELECT ROUND(AVG(planned_sandwich_estimate)::numeric(10, 2), 1) FROM analyst_events',
      'SELECT CAST(id AS varchar(20)) FROM analyst_events',
    ];
    for (const query of queries) {
      expect(guardAnalystSql(query)).toMatchObject({ ok: true });
    }
  });

  it('still rejects real tables reached through keyword parentheses', () => {
    expect(
      guardAnalystSql(
        'SELECT 1 FROM analyst_events e CROSS JOIN LATERAL (SELECT * FROM users) u'
      )
    ).toMatchObject({ ok: false });
    expect(
      guardAnalystSql(
        'SELECT 1 FROM analyst_events WHERE id = ANY(SELECT id FROM sessions)'
      )
    ).toMatchObject({ ok: false });
    expect(
      guardAnalystSql('SELECT numeric(id) FROM analyst_events')
    ).toMatchObject({ ok: false });
    expect(
      guardAnalystSql('SELECT md5(organization_name) FROM analyst_events')
    ).toMatchObject({ ok: false });
  });
  it('finds tables read inside subqueries, unions and function arguments', () => {
    // Each of these reads users while naming an analyst relation first.
    const leaks = [
      'SELECT u.email FROM analyst_events e CROSS JOIN LATERAL (SELECT email FROM users) u',
      'SELECT u.email FROM analyst_events e, (SELECT email FROM users) u',
      'SELECT u.email FROM analyst_events e JOIN (SELECT email FROM users) u ON true',
      'SELECT id FROM analyst_events e UNION SELECT email FROM users',
      'SELECT x FROM analyst_events e, generate_series((SELECT max(id) FROM users), 10) x',
      'SELECT id FROM analyst_events UNION TABLE users',
      'SELECT * FROM analyst_events e, (TABLE users) u',
      'SELECT id FROM analyst_events e LEFT JOIN LATERAL (SELECT 1 FROM analyst_collections c, sessions s) z ON true',
    ];
    for (const query of leaks) {
      expect(guardAnalystSql(query)).toMatchObject({ ok: false });
    }
  });

  it('still allows subqueries and set-returning functions over analyst data', () => {
    const queries = [
      "SELECT g->>'name', COUNT(*) FROM analyst_collections c, jsonb_array_elements(c.group_collections) g GROUP BY 1",
      'SELECT e.id FROM analyst_events e JOIN (SELECT event_request_id FROM analyst_collections) c ON c.event_request_id = e.id',
      "SELECT d::date, COALESCE(SUM(c.total_sandwiches), 0) FROM generate_series(date_trunc('year', CURRENT_DATE), CURRENT_DATE, interval '1 month') d LEFT JOIN analyst_collections c ON date_trunc('month', c.collection_date) = d GROUP BY 1",
      "SELECT status, COUNT(*) FROM analyst_events GROUP BY status UNION ALL SELECT 'x', COUNT(*) FROM analyst_collections",
    ];
    for (const query of queries) {
      expect(guardAnalystSql(query)).toMatchObject({ ok: true });
    }
  });
});
