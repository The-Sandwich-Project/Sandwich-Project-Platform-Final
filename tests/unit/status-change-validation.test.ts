/**
 * Every path that can change an event's status applies the same rules as the
 * main edit form (PATCH /api/event-requests/:id):
 *   - the target is a known, non-retired status (transitions stay allow-all,
 *     so staff can still override, e.g. new -> completed)
 *   - declined / cancelled / non_event record a reason
 *   - scheduled has an event date
 *
 * Before this fix PUT /:id, PATCH /:id/event-details, the external intake API,
 * the admin status endpoint and the live-edit socket each skipped some or all
 * of these (docs/validation-audit/event-forms.md: EF-16, EF-18, EF-26 to EF-28).
 */
import express from 'express';
import request from 'supertest';

// ---- shared mocks ----------------------------------------------------------
const mockStorage = {
  getEventRequestById: jest.fn(),
  getEventRequest: jest.fn(),
  updateEventRequest: jest.fn(),
  createEventEditRevision: jest.fn(),
};
const quiet = { log: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };

// db mock used by admin-events and external-event-requests (select ... then update ... set ... where)
const mockSelectResult = jest.fn();
const mockSet = jest.fn((_v: Record<string, unknown>) => ({ where: jest.fn().mockResolvedValue(undefined) }));
const mockDb = {
  select: jest.fn(() => {
    const chain: any = {
      from: () => chain,
      where: () => chain,
      limit: () => mockSelectResult(),
      then: (resolve: any, reject: any) => Promise.resolve(mockSelectResult()).then(resolve, reject),
    };
    return chain;
  }),
  update: jest.fn(() => ({ set: mockSet })),
};

jest.mock('../../server/db', () => ({ db: mockDb }));
jest.mock('../../server/storage-wrapper', () => ({ storage: mockStorage }));
jest.mock('../../server/storage', () => ({ storage: mockStorage }));
jest.mock('../../server/utils/production-safe-logger', () => ({ logger: quiet }));
jest.mock('../../server/middleware/logger', () => ({ logger: quiet }));
jest.mock('../../server/middleware/auth', () => ({ requirePermission: () => (_q: any, _s: any, n: any) => n() }));
jest.mock('../../server/auth', () => ({ isAuthenticated: (_q: any, _s: any, n: any) => n() }));
jest.mock('../../server/audit-logger', () => ({ AuditLogger: { logEventRequestChange: jest.fn(), log: jest.fn() } }));
jest.mock('../../server/socket-chat', () => ({ emitEventRequestUpdate: jest.fn() }));
jest.mock('../../server/google-sheets-event-requests-sync', () => ({ getEventRequestsGoogleSheetsService: jest.fn(() => null) }));
jest.mock('../../server/services/email-notification-service', () => ({ EmailNotificationService: {} }));
jest.mock('../../server/services/assignee-directory', () => ({ loadAssigneeDirectory: jest.fn(), loadAssigneesByIds: jest.fn() }));
jest.mock('../../server/utils/geocoding', () => ({ geocodeAddress: jest.fn() }));
jest.mock('../../server/utils/geocode-event', () => ({ geocodeEventIfNeeded: jest.fn() }));
jest.mock('../../server/services/event-flags', () => ({ canWriteFlags: jest.fn(), FLAGS_READ_ONLY_ERROR: '', loadCommentEvent: jest.fn() }));

import { validateStatusChange } from '../../server/utils/status-change-validation';
import { createAdminEventsRouter } from '../../server/routes/admin-events';
import externalRouter from '../../server/routes/external-event-requests';
import legacyRouter from '../../server/routes/event-requests-legacy';
import { SOCKET_PROTECTED_FIELDS } from '../../server/socket-collaboration';
import { eventRequestPatchSchema } from '@shared/event-request-patch';

const event = (over: Record<string, unknown> = {}) => ({
  id: 7,
  status: 'in_process',
  organizationName: 'Test Org',
  desiredEventDate: null,
  scheduledEventDate: null,
  declinedReason: null,
  declinedNotes: null,
  cancelledReason: null,
  nonEventReason: null,
  planningNotes: null,
  schedulingNotes: null,
  showOnVolunteerHub: false,
  deletedAt: null,
  ...over,
});

function appWith(path: string, router: any, user = { id: 'admin-1', role: 'admin', email: 'a@example.org' }) {
  const a = express();
  a.use(express.json());
  a.use((req: any, _res, next) => {
    req.user = user;
    next();
  });
  a.use(path, router);
  return a;
}

beforeEach(() => {
  jest.clearAllMocks();
  mockStorage.updateEventRequest.mockImplementation(async (_id: number, u: any) => ({ ...event(), ...u }));
});

// ---------------------------------------------------------------------------
describe('validateStatusChange (the shared rules)', () => {
  const v = (fromStatus: string, toStatus: string, updates = {}, original: Record<string, unknown> = event()) =>
    validateStatusChange({ fromStatus, toStatus, updates, original });

  it('allows any move between real statuses (staff override), e.g. new -> completed', () => {
    expect(v('new', 'completed')).toBeNull();
    expect(v('completed', 'in_process')).toBeNull();
  });

  it('treats an unchanged status as no change', () => {
    expect(v('declined', 'declined')).toBeNull();
  });

  it('rejects an unknown status value', () => {
    expect(v('new', 'party_time')?.error).toBe('INVALID_STATUS_TRANSITION');
  });

  it('rejects the retired "rescheduled" as a target', () => {
    expect(v('scheduled', 'rescheduled')?.error).toBe('INVALID_STATUS_TRANSITION');
  });

  it('lets an old record with an unrecognized status be corrected', () => {
    expect(v('contact_completed', 'completed')).toBeNull();
  });

  it('requires a reason for declined, cancelled and non_event', () => {
    expect(v('in_process', 'declined')).toMatchObject({ error: 'MISSING_REASON', reasonField: 'declinedReason' });
    expect(v('scheduled', 'cancelled')).toMatchObject({ error: 'MISSING_REASON', reasonField: 'cancelledReason' });
    expect(v('new', 'non_event')).toMatchObject({ error: 'MISSING_REASON', reasonField: 'nonEventReason' });
  });

  it('accepts the reason from this request or already on the event', () => {
    expect(v('in_process', 'declined', { declinedReason: 'Budget' })).toBeNull();
    expect(v('in_process', 'declined', {}, event({ declinedReason: 'Budget' }))).toBeNull();
    expect(v('in_process', 'declined', { planningNotes: 'They chose another org' })).toBeNull();
  });

  it('an explicit blank reason in the request overrides the stored one', () => {
    expect(v('in_process', 'declined', { declinedReason: '  ' }, event({ declinedReason: 'Budget' }))?.error).toBe('MISSING_REASON');
  });

  it('requires an event date for scheduled', () => {
    expect(v('in_process', 'scheduled')?.error).toBe('MISSING_EVENT_DATE');
    expect(v('in_process', 'scheduled', {}, event({ desiredEventDate: new Date('2027-01-10') }))).toBeNull();
    expect(v('in_process', 'scheduled', { scheduledEventDate: new Date('2027-01-10') })).toBeNull();
  });

  it('an explicit null clear of both dates in the request is respected', () => {
    const original = event({ scheduledEventDate: new Date('2027-01-10'), desiredEventDate: new Date('2027-01-10') });
    expect(v('in_process', 'scheduled', { scheduledEventDate: null, desiredEventDate: null }, original)?.error).toBe('MISSING_EVENT_DATE');
  });
});

// ---------------------------------------------------------------------------
describe('PATCH /api/event-requests/:id keeps its existing behavior', () => {
  const app = () => appWith('/api/event-requests', legacyRouter, { id: 'user-1', role: 'admin', email: 'u@example.org' } as any);

  it('still refuses a decline with no reason (same response as before)', async () => {
    mockStorage.getEventRequestById.mockResolvedValue(event());
    const res = await request(app()).patch('/api/event-requests/7').send({ status: 'declined' });
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({
      error: 'MISSING_REASON',
      requestedStatus: 'declined',
      reasonField: 'declinedReason',
      message: 'A reason or note is required to mark this event as "declined".',
    });
    expect(mockStorage.updateEventRequest).not.toHaveBeenCalled();
  });

  it('still allows an override like new -> completed', async () => {
    mockStorage.getEventRequestById.mockResolvedValue(event({ status: 'new' }));
    const res = await request(app()).patch('/api/event-requests/7').send({ status: 'completed' });
    expect(res.status).toBeLessThan(400);
    expect(mockStorage.updateEventRequest).toHaveBeenCalled();
    expect(mockStorage.updateEventRequest.mock.calls[0][1]).toMatchObject({ status: 'completed' });
  });
});

// ---------------------------------------------------------------------------
describe('PUT /api/event-requests/:id now applies the same rules (EF-18)', () => {
  const app = () => appWith('/api/event-requests', legacyRouter, { id: 'user-1', role: 'admin', email: 'u@example.org' } as any);

  it('refuses a decline with no reason', async () => {
    mockStorage.getEventRequestById.mockResolvedValue(event());
    const res = await request(app()).put('/api/event-requests/7').send({ status: 'declined' });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('MISSING_REASON');
    expect(mockStorage.updateEventRequest).not.toHaveBeenCalled();
  });

  it('refuses an unknown status', async () => {
    mockStorage.getEventRequestById.mockResolvedValue(event());
    const res = await request(app()).put('/api/event-requests/7').send({ status: 'party_time' });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('INVALID_STATUS_TRANSITION');
    expect(mockStorage.updateEventRequest).not.toHaveBeenCalled();
  });

  it('accepts a decline with a reason', async () => {
    mockStorage.getEventRequestById.mockResolvedValue(event());
    const res = await request(app()).put('/api/event-requests/7').send({ status: 'declined', declinedReason: 'Budget' });
    expect(res.status).toBeLessThan(400);
    expect(mockStorage.updateEventRequest.mock.calls[0][1]).toMatchObject({ status: 'declined', declinedReason: 'Budget' });
  });

  it('a save without a status change is unaffected (NextActionDialog)', async () => {
    mockStorage.getEventRequestById.mockResolvedValue(event());
    const res = await request(app()).put('/api/event-requests/7').send({ nextAction: 'Call Friday' });
    expect(res.status).toBeLessThan(400);
    expect(mockStorage.updateEventRequest.mock.calls[0][1]).toMatchObject({ nextAction: 'Call Friday' });
  });
});

// ---------------------------------------------------------------------------
describe('PATCH /api/event-requests/:id/event-details no longer changes status (EF-26)', () => {
  const app = () => appWith('/api/event-requests', legacyRouter, { id: 'user-1', role: 'admin', email: 'u@example.org' } as any);

  it('refuses a status change', async () => {
    mockStorage.getEventRequestById.mockResolvedValue(event());
    const res = await request(app()).patch('/api/event-requests/7/event-details').send({ status: 'completed' });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('STATUS_CHANGE_NOT_ALLOWED');
    expect(mockStorage.updateEventRequest).not.toHaveBeenCalled();
  });

  it('still saves details, and re-sending the current status is harmless', async () => {
    mockStorage.getEventRequestById.mockResolvedValue(event());
    const res = await request(app()).patch('/api/event-requests/7/event-details').send({ status: 'in_process', eventAddress: '1 Main St' });
    expect(res.status).toBeLessThan(400);
    const written = mockStorage.updateEventRequest.mock.calls[0][1];
    expect(written).toMatchObject({ eventAddress: '1 Main St' });
    expect(written).not.toHaveProperty('status');
  });
});

// ---------------------------------------------------------------------------
describe('admin PATCH /api/admin/events/:id/status (EF-28)', () => {
  const app = () => appWith('/api/admin/events', createAdminEventsRouter({ isAuthenticated: (_q: any, _s: any, n: any) => n() }));

  it('refuses a decline with no reason', async () => {
    mockSelectResult.mockResolvedValue([event()]);
    const res = await request(app()).patch('/api/admin/events/7/status').send({ status: 'declined' });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('MISSING_REASON');
    expect(mockDb.update).not.toHaveBeenCalled();
  });

  it("accepts the admin's reason and saves it in the reason column", async () => {
    mockSelectResult.mockResolvedValue([event()]);
    const res = await request(app()).patch('/api/admin/events/7/status').send({ status: 'declined', reason: 'Org closed' });
    expect(res.status).toBe(200);
    expect(mockSet.mock.calls[0][0]).toMatchObject({ status: 'declined', declinedReason: 'Org closed' });
  });

  it("doesn't overwrite a reason already on the event", async () => {
    mockSelectResult.mockResolvedValue([event({ declinedReason: 'Original reason' })]);
    const res = await request(app()).patch('/api/admin/events/7/status').send({ status: 'declined', reason: 'Fixing stuck event' });
    expect(res.status).toBe(200);
    expect(mockSet.mock.calls[0][0]).not.toHaveProperty('declinedReason');
  });

  it('still allows overrides such as new -> completed', async () => {
    mockSelectResult.mockResolvedValue([event({ status: 'new' })]);
    const res = await request(app()).patch('/api/admin/events/7/status').send({ status: 'completed' });
    expect(res.status).toBe(200);
  });

  it('refuses scheduling an event with no date', async () => {
    mockSelectResult.mockResolvedValue([event()]);
    const res = await request(app()).patch('/api/admin/events/7/status').send({ status: 'scheduled' });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('MISSING_EVENT_DATE');
  });
});

// ---------------------------------------------------------------------------
describe('external intake API PATCH /api/external/event-requests/:id (EF-16)', () => {
  const app = () => appWith('/api/external/event-requests', externalRouter);

  it('refuses an unknown status', async () => {
    mockSelectResult.mockResolvedValue([event()]);
    const res = await request(app()).patch('/api/external/event-requests/7').send({ status: 'party_time' });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('INVALID_STATUS_TRANSITION');
    expect(mockDb.update).not.toHaveBeenCalled();
  });

  it('refuses a decline with no reason, and accepts one with a reason', async () => {
    mockSelectResult.mockResolvedValue([event()]);
    expect((await request(app()).patch('/api/external/event-requests/7').send({ status: 'declined' })).body.code).toBe('MISSING_REASON');
    const ok = await request(app()).patch('/api/external/event-requests/7').send({ status: 'declined', declinedReason: 'Budget' });
    expect(ok.status).toBe(200);
    expect(mockSet.mock.calls[0][0]).toMatchObject({ status: 'declined', declinedReason: 'Budget' });
  });

  it('refuses a blank or null status with a 400 (not a database error)', async () => {
    mockSelectResult.mockResolvedValue([event()]);
    expect((await request(app()).patch('/api/external/event-requests/7').send({ status: null })).status).toBe(400);
    expect((await request(app()).patch('/api/external/event-requests/7').send({ status: '' })).status).toBe(400);
    expect(mockDb.update).not.toHaveBeenCalled();
  });

  it('maps the retired "rescheduled" to "scheduled"', async () => {
    mockSelectResult.mockResolvedValue([event({ status: 'in_process', desiredEventDate: new Date('2027-01-10') })]);
    const res = await request(app()).patch('/api/external/event-requests/7').send({ status: 'rescheduled' });
    expect(res.status).toBe(200);
    expect(mockSet.mock.calls[0][0]).toMatchObject({ status: 'scheduled' });
  });
});

// ---------------------------------------------------------------------------
describe('live-edit socket field rules (EF-27)', () => {
  it('status and audit/deletion markers are protected', () => {
    for (const f of ['status', 'deletedAt', 'deletedBy', 'externalId', 'declinedBy', 'statusChangedAt']) {
      expect(SOCKET_PROTECTED_FIELDS.has(f)).toBe(true);
    }
  });

  it('only real event fields have a rule; unknown names have none (so they are refused)', () => {
    const shape = eventRequestPatchSchema.shape as Record<string, unknown>;
    expect(Object.prototype.hasOwnProperty.call(shape, 'planningNotes')).toBe(true);
    expect(Object.prototype.hasOwnProperty.call(shape, 'notARealColumn')).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(shape, 'constructor')).toBe(false);
  });
});
