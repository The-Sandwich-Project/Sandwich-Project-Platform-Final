/**
 * The side paths that change an event's status without going through the
 * edit form follow the same rules:
 *   - toolkit sent / follow-up logged: only a NEW request moves to in_process
 *     (before: any status, so a scheduled or cancelled event was moved back)
 *   - POST /complete-event-details: scheduling needs an event date
 *     (before: "Skip validation entirely")
 *   - notification Approve / Decline: same rules, statusChangedAt set,
 *     deleted events refused, Undo restores the previous status (before:
 *     always 'new'), and a broken rule is a 400, not a 500.
 */
import express from 'express';
import request from 'supertest';

const mockStorage = {
  getEventRequestById: jest.fn(),
  getEventRequest: jest.fn(),
  updateEventRequest: jest.fn(),
  createEventEditRevision: jest.fn(),
};
const quiet = { log: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
const mockExecute = jest.fn().mockResolvedValue({ rows: [] });

// Raw SQL goes through executeRawSql (it returns the rows array).
const mockRawSql = jest.fn().mockResolvedValue([]);
jest.mock('../../server/db', () => ({
  db: { execute: mockExecute },
  executeRawSql: (...args: unknown[]) => mockRawSql(...args),
}));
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

import { statusAfterFirstContact } from '../../server/utils/status-change-validation';
import {
  planNotificationStatusChange,
  statusToRestoreOnUndo,
  StatusActionError,
} from '../../server/utils/notification-status-action';
import legacyRouter from '../../server/routes/event-requests-legacy';

const NOW = new Date('2026-12-09T15:00:00Z');

const event = (over: Record<string, unknown> = {}) => ({
  id: 7,
  status: 'new',
  organizationName: 'Test Org',
  desiredEventDate: null,
  scheduledEventDate: null,
  declinedReason: null,
  declinedNotes: null,
  planningNotes: null,
  schedulingNotes: null,
  tspContact: 'someone',
  contactAttemptsLog: [],
  deletedAt: null,
  ...over,
});

function app() {
  const a = express();
  a.use(express.json());
  a.use((req: any, _res, next) => {
    req.user = { id: 'user-1', role: 'admin', email: 'u@example.org' };
    next();
  });
  a.use('/api/event-requests', legacyRouter);
  return a;
}

beforeEach(() => {
  jest.clearAllMocks();
  mockStorage.updateEventRequest.mockImplementation(async (_id: number, u: any) => ({ ...event(), ...u }));
});

// ---------------------------------------------------------------------------
describe('statusAfterFirstContact', () => {
  it('moves only a new request to in_process', () => {
    expect(statusAfterFirstContact('new')).toBe('in_process');
  });

  it.each(['in_process', 'scheduled', 'standby', 'stalled', 'cancelled', 'declined', 'completed', 'non_event', '', null])(
    'leaves %p alone',
    (status) => {
      expect(statusAfterFirstContact(status as any)).toBeNull();
    },
  );
});

// ---------------------------------------------------------------------------
describe('PATCH /:id/toolkit-sent', () => {
  const firstUpdate = () => mockStorage.updateEventRequest.mock.calls[0][1];

  it('moves a new request to in_process and stamps statusChangedAt', async () => {
    mockStorage.getEventRequestById.mockResolvedValue(event({ status: 'new' }));
    const res = await request(app()).patch('/api/event-requests/7/toolkit-sent').send({});
    expect(res.status).toBe(200);
    expect(firstUpdate()).toMatchObject({ toolkitSent: true, status: 'in_process' });
    expect(firstUpdate().statusChangedAt).toBeInstanceOf(Date);
  });

  it.each(['scheduled', 'standby', 'cancelled', 'stalled'])('does not change a %s event', async (status) => {
    mockStorage.getEventRequestById.mockResolvedValue(event({ status }));
    const res = await request(app()).patch('/api/event-requests/7/toolkit-sent').send({});
    expect(res.status).toBe(200);
    expect(firstUpdate()).toMatchObject({ toolkitSent: true });
    expect(firstUpdate()).not.toHaveProperty('status');
    expect(firstUpdate()).not.toHaveProperty('statusChangedAt');
    // the contact log doesn't claim a status move either
    const log = mockStorage.updateEventRequest.mock.calls[1][1].contactAttemptsLog;
    expect(log[log.length - 1].notes).toBe('Toolkit sent');
  });
});

// ---------------------------------------------------------------------------
describe('POST /follow-up', () => {
  const sqlText = () => {
    const query = mockRawSql.mock.calls[0][0];
    return JSON.stringify(query.queryChunks ?? query);
  };

  it('only moves a new request to in_process, inside the atomic update', async () => {
    mockStorage.getEventRequestById.mockResolvedValue(event({ status: 'scheduled' }));
    await request(app()).post('/api/event-requests/follow-up').send({ id: 7, method: 'call', notes: 'Spoke to them' });
    expect(mockRawSql).toHaveBeenCalled();
    const text = sqlText();
    expect(text).toContain("status = CASE WHEN er.status = 'new' THEN 'in_process' ELSE er.status END");
    expect(text).toContain("status_changed_at = CASE WHEN er.status = 'new' THEN NOW() ELSE er.status_changed_at END");
    expect(text).not.toContain("status = 'in_process'");
  });
});

// ---------------------------------------------------------------------------
describe('POST /complete-event-details', () => {
  it('refuses to schedule an event with no date', async () => {
    mockStorage.getEventRequestById.mockResolvedValue(event({ status: 'in_process' }));
    const res = await request(app()).post('/api/event-requests/complete-event-details').send({ id: 7, eventAddress: '1 Main St' });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('MISSING_EVENT_DATE');
    expect(mockStorage.updateEventRequest).not.toHaveBeenCalled();
  });

  it('schedules when a date is sent, and stamps statusChangedAt', async () => {
    mockStorage.getEventRequestById.mockResolvedValue(event({ status: 'in_process' }));
    const res = await request(app())
      .post('/api/event-requests/complete-event-details')
      .send({ id: 7, desiredEventDate: '2027-01-10' });
    expect(res.status).toBe(200);
    const sent = mockStorage.updateEventRequest.mock.calls[0][1];
    expect(sent.status).toBe('scheduled');
    expect(sent.statusChangedAt).toBeInstanceOf(Date);
  });

  it('schedules when the event already has a date', async () => {
    mockStorage.getEventRequestById.mockResolvedValue(
      event({ status: 'in_process', scheduledEventDate: new Date('2027-01-10T00:00:00Z') }),
    );
    const res = await request(app()).post('/api/event-requests/complete-event-details').send({ id: 7 });
    expect(res.status).toBe(200);
  });

  it('returns 404 for an unknown event', async () => {
    mockStorage.getEventRequestById.mockResolvedValue(undefined);
    const res = await request(app()).post('/api/event-requests/complete-event-details').send({ id: 999 });
    expect(res.status).toBe(404);
    expect(mockStorage.updateEventRequest).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
describe('notification Approve / Decline (planNotificationStatusChange)', () => {
  const plan = (ev: Record<string, unknown>, action: string, data?: Record<string, unknown>) =>
    planNotificationStatusChange(ev, action, data, NOW);
  const failure = (fn: () => unknown) => {
    try {
      fn();
    } catch (e) {
      return e as StatusActionError;
    }
    throw new Error('expected a StatusActionError');
  };

  it('approve without a date is a 400 with the rule message', () => {
    const err = failure(() => plan(event({ status: 'in_process' }), 'approve'));
    expect(err).toBeInstanceOf(StatusActionError);
    expect(err.statusCode).toBe(400);
    expect(err.details?.error).toBe('MISSING_EVENT_DATE');
  });

  it('approve with a date schedules, stamps statusChangedAt and remembers the old status', () => {
    const result = plan(event({ status: 'in_process', desiredEventDate: new Date('2027-01-10T00:00:00Z') }), 'accept');
    expect(result.previousStatus).toBe('in_process');
    expect(result.updates).toMatchObject({ status: 'scheduled', statusChangedAt: NOW, updatedAt: NOW });
  });

  it('decline without a reason is a 400', () => {
    const err = failure(() => plan(event({ status: 'in_process' }), 'decline'));
    expect(err.statusCode).toBe(400);
    expect(err.details?.error).toBe('MISSING_REASON');
  });

  it('decline saves the reason sent with the action', () => {
    const result = plan(event({ status: 'in_process' }), 'reject', { reason: '  Budget  ' });
    expect(result.updates).toMatchObject({ status: 'declined', declinedReason: 'Budget', statusChangedAt: NOW });
  });

  it('decline keeps a reason already on the event', () => {
    const result = plan(event({ status: 'in_process', declinedReason: 'Original' }), 'decline', { reason: 'New' });
    expect(result.updates).not.toHaveProperty('declinedReason');
    expect(result.updates.status).toBe('declined');
  });

  it('refuses a soft-deleted event (404)', () => {
    const err = failure(() => plan(event({ deletedAt: new Date(), desiredEventDate: new Date() }), 'approve'));
    expect(err.statusCode).toBe(404);
  });

  it('does not re-stamp statusChangedAt when the status is unchanged', () => {
    const result = plan(event({ status: 'scheduled', desiredEventDate: new Date() }), 'approve');
    expect(result.updates).not.toHaveProperty('statusChangedAt');
  });
});

describe('notification Undo (statusToRestoreOnUndo)', () => {
  it('restores the status the event had before the action', () => {
    expect(statusToRestoreOnUndo({ result: { previousStatus: 'standby' } })).toBe('standby');
  });

  it("falls back to 'new' for history rows written before previousStatus was stored", () => {
    expect(statusToRestoreOnUndo({})).toBe('new');
    expect(statusToRestoreOnUndo(null)).toBe('new');
    expect(statusToRestoreOnUndo({ result: { previousStatus: '' } })).toBe('new');
  });
});
