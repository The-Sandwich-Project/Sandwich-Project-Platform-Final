/**
 * Regression tests: automatic "past event -> completed" must never touch
 * soft-deleted events (deleted_at IS NOT NULL).
 *
 * Two background processes auto-complete events:
 *   - nightly cron   autoCompletePassedEvents   (server/services/cron-jobs.ts)
 *   - 30-min sync    autoTransitionPastEvents   (server/background-sync-service.ts)
 * The 30-minute sync used to have no deleted_at filter, so it rewrote deleted
 * rows (status + updated_at) on every run.
 *
 * Postgres is not available to unit tests, so the WHERE clauses are rendered
 * with Drizzle's real Postgres dialect and checked exactly, and the jobs are
 * run against a mocked db to prove they use those clauses.
 */

// ---- mocked db (shared by both jobs) --------------------------------------
const mockReturning = jest.fn();
const mockUpdateWhere = jest.fn((_cond: unknown) => ({ returning: mockReturning }));
const mockSet = jest.fn((_values: Record<string, unknown>) => ({ where: mockUpdateWhere }));
const mockUpdate = jest.fn((_table: unknown) => ({ set: mockSet }));
const mockSelectWhere = jest.fn();
const mockFrom = jest.fn((_table: unknown) => ({ where: mockSelectWhere }));
const mockSelect = jest.fn(() => ({ from: mockFrom }));
const mockDb = { update: mockUpdate, select: mockSelect };

const quietLogger = { info: jest.fn(), debug: jest.fn(), warn: jest.fn(), error: jest.fn(), log: jest.fn() };

// background-sync-service.ts imports './db.js' (with extension); cron-jobs.ts imports '../db'.
jest.mock('../../server/db.js', () => ({ db: mockDb }), { virtual: true });
jest.mock('../../server/db', () => ({ db: mockDb }));
jest.mock('../../server/utils/logger', () => ({ createServiceLogger: () => quietLogger, logError: jest.fn() }));
jest.mock('../../server/utils/logger.js', () => ({ createServiceLogger: () => quietLogger, logError: jest.fn() }), { virtual: true });
jest.mock('../../server/utils/production-safe-logger', () => ({ logger: quietLogger }));

// background-sync-service.ts dependencies
jest.mock('../../server/google-sheets-sync', () => ({ GoogleSheetsSyncService: jest.fn() }));
jest.mock('../../server/google-sheets-event-requests-sync', () => ({ getEventRequestsGoogleSheetsService: jest.fn() }));
jest.mock('../../server/config/organization', () => ({ ADMIN_EMAIL: 'admin@example.org' }));
jest.mock('../../server/services/application-error-logger', () => ({ logApplicationError: jest.fn(), sendDailyErrorDigest: jest.fn() }));

// cron-jobs.ts dependencies (only autoCompletePassedEvents is exercised)
jest.mock('node-cron', () => ({ __esModule: true, default: { schedule: jest.fn(() => ({ stop: jest.fn() })) } }));
jest.mock('../../server/services/host-availability-scraper', () => ({}));
jest.mock('../../server/services/email-notification-service', () => ({ EmailNotificationService: {} }));
jest.mock('../../server/sms-service', () => ({}));
jest.mock('../../server/services/ai-impact-reports', () => ({}));
jest.mock('../../server/services/weekly-digest-service', () => ({}));
jest.mock('../../server/utils/notification-suppression', () => ({}));
jest.mock('../../server/services/admin-weekly-digest-service', () => ({}));
jest.mock('../../server/services/prediction-alert-service', () => ({}));
jest.mock('../../server/services/check-in-reminder-service', () => ({}));
jest.mock('../../server/services/tsp-contact-followup-service', () => ({}));
jest.mock('../../server/services/sms-log', () => ({}));
jest.mock('../../server/services/notifications/preferences', () => ({}));
jest.mock('../../server/services/collections/collective-learning-auto-log', () => ({}));
jest.mock('../../server/services/people/volunteer-sheet-sync', () => ({}));
jest.mock('../../server/services/db-backup-service', () => ({}));

import { PgDialect } from 'drizzle-orm/pg-core';
import type { SQL } from 'drizzle-orm';
import {
  backgroundSyncAutoCompleteWhere,
  nightlyAutoCompleteWhere,
  nightlyAutoCompleteRowWhere,
} from '../../server/utils/auto-complete-eligibility';
import { BackgroundSyncService } from '../../server/background-sync-service';
import { autoCompletePassedEvents } from '../../server/services/cron-jobs';

const dialect = new PgDialect();
const render = (cond: unknown) => dialect.sqlToQuery(cond as SQL);

const NOT_DELETED = '"event_requests"."deleted_at" is null';
const CUTOFF = new Date('2026-12-02T00:00:00.000Z');

beforeEach(() => jest.clearAllMocks());

// ---------------------------------------------------------------------------
describe('30-minute background sync (autoTransitionPastEvents)', () => {
  const cond = render(backgroundSyncAutoCompleteWhere(CUTOFF));

  it('a deleted past event is not marked completed: deleted_at IS NULL is ANDed at the top level', () => {
    // The whole condition is one AND whose first term is the deleted filter, so
    // a row with deleted_at set can never match, whatever its status or date.
    expect(cond.sql.startsWith(`(${NOT_DELETED} and `)).toBe(true);
    expect(cond.sql.endsWith(')')).toBe(true);
  });

  it('an active past event keeps the intended auto-completion rule (status + strictly-before cutoff)', () => {
    expect(cond.sql).toBe(
      `(${NOT_DELETED} and ` +
        `("event_requests"."status" = $1 or "event_requests"."status" = $2) and ` +
        `(("event_requests"."scheduled_event_date" is not null and "event_requests"."scheduled_event_date" < $3) or ` +
        `("event_requests"."scheduled_event_date" is null and "event_requests"."desired_event_date" < $4)))`,
    );
    expect(cond.params.slice(0, 2)).toEqual(['scheduled', 'rescheduled']);
  });

  it('an event with no scheduled date keeps the intended fallback to the requested date', () => {
    // scheduled_event_date NULL -> compare desired_event_date; both NULL -> no branch is true.
    expect(cond.sql).toContain('"event_requests"."scheduled_event_date" is null and "event_requests"."desired_event_date" < $4');
    expect(cond.params[2]).toBe(cond.params[3]); // same cutoff for both branches
  });

  it('the job sends exactly this condition with status=completed and the UTC-midnight cutoff', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-12-02T05:47:10.000Z'));
    try {
      mockReturning.mockResolvedValue([]);
      const service = new BackgroundSyncService({} as any);
      await (service as any).autoTransitionPastEvents();

      expect(mockUpdate).toHaveBeenCalledTimes(1);
      expect(mockSet.mock.calls[0][0]).toMatchObject({ status: 'completed' });
      const sent = render(mockUpdateWhere.mock.calls[0][0]);
      expect(sent.sql).toBe(cond.sql);
      expect(sent.sql.startsWith(`(${NOT_DELETED} and `)).toBe(true);
      // cutoff is the start of the current UTC day (unchanged behavior)
      const expectedCutoff = new Date('2026-12-02T00:00:00.000Z');
      expect(sent.params).toEqual(render(backgroundSyncAutoCompleteWhere(expectedCutoff)).params);
    } finally {
      jest.useRealTimers();
    }
  });
});

// ---------------------------------------------------------------------------
describe('nightly cron (autoCompletePassedEvents)', () => {
  const TODAY = new Date('2026-12-02T00:00:00.000Z');

  it('a deleted past event is not selected: deleted_at IS NULL is part of the select', () => {
    const cond = render(nightlyAutoCompleteWhere(TODAY));
    // Same fragments the cron always used, plus the deleted filter it already had.
    expect(cond.sql).toBe(
      `("event_requests"."status" IN ('scheduled', 'rescheduled') and ` +
        `"event_requests"."scheduled_event_date" < $1 and ${NOT_DELETED})`,
    );
    expect(cond.params).toEqual([TODAY]); // raw Date passed to the driver, as before
  });

  it('an event with no scheduled date keeps the intended behavior: not auto-completed (no requested-date fallback)', () => {
    const cond = render(nightlyAutoCompleteWhere(TODAY));
    expect(cond.sql).not.toContain('desired_event_date');
  });

  it('the per-row update re-checks deletion, so an event deleted after the select is not resurrected', () => {
    const cond = render(nightlyAutoCompleteRowWhere(42));
    expect(cond.sql).toBe(`("event_requests"."id" = $1 and ${NOT_DELETED})`);
    expect(cond.params).toEqual([42]);
  });

  it('active past events are completed; one deleted mid-run is skipped and not counted', async () => {
    mockSelectWhere.mockResolvedValue([
      { id: 1, organizationName: 'Active Org', scheduledEventDate: new Date('2026-11-20T00:00:00Z') },
      { id: 2, organizationName: 'Deleted Mid-run', scheduledEventDate: new Date('2026-11-21T00:00:00Z') },
    ]);
    // Row 1 updates; row 2's guarded update matches nothing (deleted after the select).
    mockReturning.mockResolvedValueOnce([{ id: 1 }]).mockResolvedValueOnce([]);

    const result = await autoCompletePassedEvents();

    expect(result.eventsCompleted).toBe(1);
    expect(result.errors).toBe(0);
    expect(render(mockSelectWhere.mock.calls[0][0]).sql).toContain(NOT_DELETED);
    expect(mockSet.mock.calls[0][0]).toMatchObject({ status: 'completed' });
    expect(render(mockUpdateWhere.mock.calls[0][0]).params).toEqual([1]);
    expect(render(mockUpdateWhere.mock.calls[1][0]).sql).toContain(NOT_DELETED);
  });
});

// ---------------------------------------------------------------------------
describe('consistency between the two jobs', () => {
  it('both auto-complete jobs exclude soft-deleted events', () => {
    expect(render(backgroundSyncAutoCompleteWhere(CUTOFF)).sql).toContain(NOT_DELETED);
    expect(render(nightlyAutoCompleteWhere(CUTOFF)).sql).toContain(NOT_DELETED);
    expect(render(nightlyAutoCompleteRowWhere(1)).sql).toContain(NOT_DELETED);
  });
});
