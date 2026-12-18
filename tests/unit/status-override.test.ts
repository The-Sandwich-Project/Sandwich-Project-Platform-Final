/**
 * Status rules are warnings staff can override ("Save anyway"), not hard
 * blocks. A request breaking a reason/date rule gets a 400 with
 * canOverride: true; resent with acknowledgeStatusWarnings: true it is saved
 * and an audit_logs row (STATUS_RULE_OVERRIDE) records who overrode what.
 * An unknown status value is never overridable. The external intake API
 * (another system, not a signed-in person) can't override.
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

import {
  checkStatusChange,
  takeStatusOverride,
  STATUS_OVERRIDE_FLAG,
} from '../../server/utils/status-change-validation';
import { planNotificationStatusChange } from '../../server/utils/notification-status-action';
import { STATUS_RULE_OVERRIDE_ACTION } from '../../server/utils/status-rule-override';
import { offersStatusOverride, statusOverridePrompt, withStatusOverride } from '@shared/status-override';
import { AuditLogger } from '../../server/audit-logger';
import { createAdminEventsRouter } from '../../server/routes/admin-events';
import externalRouter from '../../server/routes/external-event-requests';
import legacyRouter from '../../server/routes/event-requests-legacy';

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

const overrideRows = () =>
  (AuditLogger.log as jest.Mock).mock.calls.filter((c) => c[0] === STATUS_RULE_OVERRIDE_ACTION);

// ---------------------------------------------------------------------------
describe('checkStatusChange', () => {
  const check = (toStatus: string, override: boolean, original = event()) =>
    checkStatusChange({ fromStatus: 'in_process', toStatus, updates: {}, original, override });

  it('a missing reason or date is blocked, but offered as overridable', () => {
    for (const to of ['declined', 'scheduled']) {
      const r = check(to, false);
      expect(r.outcome).toBe('blocked');
      if (r.outcome === 'blocked') {
        expect(r.response.canOverride).toBe(true);
        expect(r.response.overrideFlag).toBe(STATUS_OVERRIDE_FLAG);
      }
    }
  });

  it('with the flag, a missing reason or date goes through as an override', () => {
    expect(check('declined', true)).toMatchObject({ outcome: 'overridden', warning: { error: 'MISSING_REASON' } });
    expect(check('scheduled', true)).toMatchObject({ outcome: 'overridden', warning: { error: 'MISSING_EVENT_DATE' } });
  });

  it('an unknown status is never overridable', () => {
    const r = check('party_time', true);
    expect(r.outcome).toBe('blocked');
    if (r.outcome === 'blocked') expect(r.response.canOverride).toBe(false);
  });

  it('a change that passes the rules is just ok', () => {
    expect(check('completed', false)).toEqual({ outcome: 'ok' });
  });
});

describe('takeStatusOverride', () => {
  it('reads the flag and removes it from the body', () => {
    const body: Record<string, unknown> = { status: 'declined', [STATUS_OVERRIDE_FLAG]: true };
    expect(takeStatusOverride(body)).toBe(true);
    expect(body).toEqual({ status: 'declined' });
  });

  it('only literal true counts', () => {
    expect(takeStatusOverride({ [STATUS_OVERRIDE_FLAG]: 'true' })).toBe(false);
    expect(takeStatusOverride(undefined)).toBe(false);
  });
});

describe('shared client helpers', () => {
  it('offer "Save anyway" only for a 400 that says canOverride', () => {
    expect(offersStatusOverride(400, { canOverride: true })).toBe(true);
    expect(offersStatusOverride(400, { canOverride: false })).toBe(false);
    expect(offersStatusOverride(500, { canOverride: true })).toBe(false);
    expect(offersStatusOverride(400, null)).toBe(false);
  });

  it('build the prompt from the rule message and add the flag to the body', () => {
    expect(statusOverridePrompt({ message: 'An event date is required.' })).toMatch(/^An event date is required\.\n\nSave anyway\?/);
    expect(withStatusOverride({ status: 'scheduled' })).toEqual({ status: 'scheduled', [STATUS_OVERRIDE_FLAG]: true });
  });
});

// ---------------------------------------------------------------------------
describe('PATCH /api/event-requests/:id', () => {
  const app = () => appWith('/api/event-requests', legacyRouter, { id: 'user-1', role: 'admin', email: 'u@example.org' } as any);

  it('without the flag: 400 that offers an override; nothing saved', async () => {
    mockStorage.getEventRequestById.mockResolvedValue(event());
    const res = await request(app()).patch('/api/event-requests/7').send({ status: 'declined' });
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ error: 'MISSING_REASON', canOverride: true, overrideFlag: STATUS_OVERRIDE_FLAG });
    expect(mockStorage.updateEventRequest).not.toHaveBeenCalled();
    expect(overrideRows()).toHaveLength(0);
  });

  it('with the flag: saved, the flag is not stored, and the override is audited', async () => {
    mockStorage.getEventRequestById.mockResolvedValue(event());
    const res = await request(app())
      .patch('/api/event-requests/7')
      .send({ status: 'declined', [STATUS_OVERRIDE_FLAG]: true });
    expect(res.status).toBeLessThan(400);
    const saved = mockStorage.updateEventRequest.mock.calls[0][1];
    expect(saved.status).toBe('declined');
    expect(saved).not.toHaveProperty(STATUS_OVERRIDE_FLAG);
    expect(overrideRows()).toHaveLength(1);
    const [, table, recordId, oldData, newData, context] = overrideRows()[0];
    expect(table).toBe('event_requests');
    expect(recordId).toBe('7');
    expect(oldData).toEqual({ status: 'in_process' });
    expect(newData).toMatchObject({ status: 'declined', rule: 'MISSING_REASON', path: 'PATCH /api/event-requests/:id' });
    expect(context.userId).toBe('user-1');
  });

  it('the flag does not let an unknown status through', async () => {
    mockStorage.getEventRequestById.mockResolvedValue(event());
    const res = await request(app())
      .patch('/api/event-requests/7')
      .send({ status: 'party_time', [STATUS_OVERRIDE_FLAG]: true });
    expect(res.status).toBe(400);
    expect(res.body.canOverride).toBe(false);
    expect(mockStorage.updateEventRequest).not.toHaveBeenCalled();
  });
});

describe('PUT /api/event-requests/:id', () => {
  const app = () => appWith('/api/event-requests', legacyRouter, { id: 'user-1', role: 'admin', email: 'u@example.org' } as any);

  it('scheduling with no date can be overridden, and is audited', async () => {
    mockStorage.getEventRequestById.mockResolvedValue(event());
    const blocked = await request(app()).put('/api/event-requests/7').send({ status: 'scheduled' });
    expect(blocked.status).toBe(400);
    expect(blocked.body.canOverride).toBe(true);

    const res = await request(app()).put('/api/event-requests/7').send({ status: 'scheduled', [STATUS_OVERRIDE_FLAG]: true });
    expect(res.status).toBeLessThan(400);
    expect(overrideRows()).toHaveLength(1);
    expect(overrideRows()[0][4]).toMatchObject({ rule: 'MISSING_EVENT_DATE', path: 'PUT /api/event-requests/:id' });
  });
});

describe('POST /api/event-requests/complete-event-details', () => {
  const app = () => appWith('/api/event-requests', legacyRouter, { id: 'user-1', role: 'admin', email: 'u@example.org' } as any);

  it('scheduling with no date can be overridden, and is audited', async () => {
    mockStorage.getEventRequestById.mockResolvedValue(event());
    const res = await request(app())
      .post('/api/event-requests/complete-event-details')
      .send({ id: 7, [STATUS_OVERRIDE_FLAG]: true });
    expect(res.status).toBe(200);
    const saved = mockStorage.updateEventRequest.mock.calls[0][1];
    expect(saved.status).toBe('scheduled');
    expect(saved).not.toHaveProperty(STATUS_OVERRIDE_FLAG);
    expect(overrideRows()).toHaveLength(1);
  });
});

describe('admin PATCH /api/admin/events/:id/status', () => {
  const app = () => appWith('/api/admin/events', createAdminEventsRouter({ isAuthenticated: (_q: any, _s: any, n: any) => n() }));

  it('a decline with no reason can be overridden, and is audited', async () => {
    mockSelectResult.mockResolvedValue([event()]);
    const res = await request(app())
      .patch('/api/admin/events/7/status')
      .send({ status: 'declined', [STATUS_OVERRIDE_FLAG]: true });
    expect(res.status).toBe(200);
    expect(mockSet.mock.calls[0][0]).toMatchObject({ status: 'declined' });
    expect(overrideRows()).toHaveLength(1);
  });
});

describe('external intake API (another system, not staff)', () => {
  const app = () => appWith('/api/external/event-requests', externalRouter);

  it('cannot override: the flag is ignored', async () => {
    mockSelectResult.mockResolvedValue([event()]);
    const res = await request(app())
      .patch('/api/external/event-requests/7')
      .send({ status: 'declined', [STATUS_OVERRIDE_FLAG]: true });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('MISSING_REASON');
    expect(mockDb.update).not.toHaveBeenCalled();
  });
});

describe('notification Approve / Decline', () => {
  it('a decline with no reason can be overridden; the plan carries the warning to audit', () => {
    const plan = planNotificationStatusChange(event(), 'decline', { [STATUS_OVERRIDE_FLAG]: true }, new Date());
    expect(plan.updates.status).toBe('declined');
    expect(plan.overriddenWarning?.error).toBe('MISSING_REASON');
  });

  it('without the flag the error says it can be overridden', () => {
    try {
      planNotificationStatusChange(event(), 'decline', {}, new Date());
      throw new Error('expected a refusal');
    } catch (e: any) {
      expect(e.statusCode).toBe(400);
      expect(e.details.canOverride).toBe(true);
    }
  });
});
