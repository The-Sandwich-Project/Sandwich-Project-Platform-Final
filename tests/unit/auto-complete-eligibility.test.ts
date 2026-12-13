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
 * Both jobs also decide "past" by the Eastern calendar day: comparing to a UTC
 * midnight completed today's events from 7pm Eastern, while they were happening.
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
  autoCompleteValues,
} from '../../server/utils/auto-complete-eligibility';
import { BackgroundSyncService } from '../../server/background-sync-service';
import { autoCompletePassedEvents } from '../../server/services/cron-jobs';

const dialect = new PgDialect();
const render = (cond: unknown) => dialect.sqlToQuery(cond as SQL);

const NOT_DELETED = '"event_requests"."deleted_at" is null';
const TODAY_KEY = '2026-12-02'; // Eastern calendar day
// 8:30pm Eastern on Dec 2 = 01:30 UTC on Dec 3: UTC has already rolled over.
const EVENING_EASTERN = new Date('2026-12-03T01:30:00.000Z');

beforeEach(() => jest.clearAllMocks());

// ---------------------------------------------------------------------------
describe('30-minute background sync (autoTransitionPastEvents)', () => {
  const cond = render(backgroundSyncAutoCompleteWhere(TODAY_KEY));

  it('a deleted past event is not marked completed: deleted_at IS NULL is ANDed at the top level', () => {
    // The whole condition is one AND whose first term is the deleted filter, so
    // a row with deleted_at set can never match, whatever its status or date.
    expect(cond.sql.startsWith(`(${NOT_DELETED} and `)).toBe(true);
    expect(cond.sql.endsWith(')')).toBe(true);
  });

  it('an active past event keeps the intended auto-completion rule (status + day strictly before today)', () => {
    expect(cond.sql).toBe(
      `(${NOT_DELETED} and ` +
        `("event_requests"."status" = $1 or "event_requests"."status" = $2) and ` +
        `(("event_requests"."scheduled_event_date" is not null and "event_requests"."scheduled_event_date" < $3::date) or ` +
        `("event_requests"."scheduled_event_date" is null and "event_requests"."desired_event_date" < $4::date)))`,
    );
    expect(cond.params).toEqual(['scheduled', 'rescheduled', TODAY_KEY, TODAY_KEY]);
  });

  it('an event with no scheduled date keeps the intended fallback to the requested date', () => {
    // scheduled_event_date NULL -> compare desired_event_date; both NULL -> no branch is true.
    expect(cond.sql).toContain('"event_requests"."scheduled_event_date" is null and "event_requests"."desired_event_date" < $4::date');
    expect(cond.params[2]).toBe(cond.params[3]); // same day for both branches
  });

  it('in the evening (Eastern), today is still today: a same-day event is not completed mid-event', async () => {
    jest.useFakeTimers().setSystemTime(EVENING_EASTERN);
    try {
      mockReturning.mockResolvedValue([]);
      const service = new BackgroundSyncService({} as any);
      await (service as any).autoTransitionPastEvents();

      expect(mockUpdate).toHaveBeenCalledTimes(1);
      const sent = render(mockUpdateWhere.mock.calls[0][0]);
      expect(sent.sql).toBe(cond.sql);
      // Dec 2 in Eastern, not Dec 3 (UTC): Dec 2 events are not "before today".
      expect(sent.params).toEqual(['scheduled', 'rescheduled', '2026-12-02', '2026-12-02']);
    } finally {
      jest.useRealTimers();
    }
  });

  it('records when the status changed (status_changed_at), not just updated_at', async () => {
    jest.useFakeTimers().setSystemTime(EVENING_EASTERN);
    try {
      mockReturning.mockResolvedValue([]);
      await (new BackgroundSyncService({} as any) as any).autoTransitionPastEvents();
      expect(mockSet.mock.calls[0][0]).toEqual({
        status: 'completed',
        statusChangedAt: EVENING_EASTERN,
        updatedAt: EVENING_EASTERN,
      });
    } finally {
      jest.useRealTimers();
    }
  });
});

// ---------------------------------------------------------------------------
describe('nightly cron (autoCompletePassedEvents)', () => {
  it('a deleted past event is not selected: deleted_at IS NULL is part of the select', () => {
    const cond = render(nightlyAutoCompleteWhere(TODAY_KEY));
    expect(cond.sql).toBe(
      `("event_requests"."status" IN ('scheduled', 'rescheduled') and ` +
        `"event_requests"."scheduled_event_date" < $1::date and ${NOT_DELETED})`,
    );
    expect(cond.params).toEqual([TODAY_KEY]);
  });

  it('an event with no scheduled date keeps the intended behavior: not auto-completed (no requested-date fallback)', () => {
    const cond = render(nightlyAutoCompleteWhere(TODAY_KEY));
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

    jest.useFakeTimers().setSystemTime(EVENING_EASTERN); // e.g. an admin clicks "run now" at 8:30pm
    let result;
    try {
      result = await autoCompletePassedEvents();
    } finally {
      jest.useRealTimers();
    }

    expect(render(mockSelectWhere.mock.calls[0][0]).params).toEqual(['2026-12-02']); // Eastern day, not UTC
    expect(mockSet.mock.calls[0][0]).toEqual({ status: 'completed', statusChangedAt: EVENING_EASTERN, updatedAt: EVENING_EASTERN });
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
    expect(render(backgroundSyncAutoCompleteWhere(TODAY_KEY)).sql).toContain(NOT_DELETED);
    expect(render(nightlyAutoCompleteWhere(TODAY_KEY)).sql).toContain(NOT_DELETED);
    expect(render(nightlyAutoCompleteRowWhere(1)).sql).toContain(NOT_DELETED);
  });

  it('both compare against the same Eastern day and write the same completion values', () => {
    expect(render(backgroundSyncAutoCompleteWhere(TODAY_KEY)).params).toContain(TODAY_KEY);
    expect(render(nightlyAutoCompleteWhere(TODAY_KEY)).params).toEqual([TODAY_KEY]);
    const now = new Date('2026-12-02T12:00:00Z');
    expect(autoCompleteValues(now)).toEqual({ status: 'completed', statusChangedAt: now, updatedAt: now });
  });
});
