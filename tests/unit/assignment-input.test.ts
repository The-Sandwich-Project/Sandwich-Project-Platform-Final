/**
 * Assignment inputs are checked before they're saved
 * (docs/validation-audit/event-forms.md):
 *   EF-21  PATCH /api/event-requests/:id/drivers       driver ID lists
 *   EF-23  PATCH /api/event-requests/:id/recipients    recipient IDs and sandwich counts
 *   EF-24  POST  /api/volunteer-hub/signup/:eventId     deleted / closed events
 *   EF-29  PATCH /api/event-requests/volunteers/:id     only status and notes
 */
import express from 'express';
import request from 'supertest';

const mockStorage = {
  getEventRequestById: jest.fn(),
  updateEventRequest: jest.fn(),
  updateEventVolunteer: jest.fn(),
};
const quiet = { log: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };

// db.select()...limit() answers from a queue, in call order.
const selectQueue: unknown[][] = [];
const mockSelect = jest.fn(() => {
  const chain: any = {
    from: () => chain,
    where: () => chain,
    orderBy: () => chain,
    innerJoin: () => chain,
    leftJoin: () => chain,
    limit: async () => selectQueue.shift() ?? [],
    then: (resolve: any, reject: any) => Promise.resolve(selectQueue.shift() ?? []).then(resolve, reject),
  };
  return chain;
});
const mockDb = {
  select: mockSelect,
  insert: jest.fn(() => ({ values: () => ({ returning: async () => [] }) })),
  update: jest.fn(() => ({ set: () => ({ where: async () => undefined }) })),
};

jest.mock('../../server/db', () => ({ db: mockDb }));
jest.mock('../../server/storage-wrapper', () => ({ storage: mockStorage }));
jest.mock('../../server/storage', () => ({ storage: mockStorage }));
jest.mock('../../server/utils/production-safe-logger', () => ({ logger: quiet }));
jest.mock('../../server/middleware/logger', () => ({ logger: quiet }));
jest.mock('../../server/middleware/auth', () => ({ requirePermission: () => (_q: any, _s: any, n: any) => n() }));
jest.mock('../../server/auth', () => ({ isAuthenticated: (_q: any, _s: any, n: any) => n() }));
jest.mock('@shared/unified-auth-utils', () => ({ hasPermission: () => true }));
jest.mock('../../server/audit-logger', () => ({ AuditLogger: { logEventRequestChange: jest.fn(), log: jest.fn() } }));
jest.mock('../../server/socket-chat', () => ({ emitEventRequestUpdate: jest.fn() }));
jest.mock('../../server/google-sheets-event-requests-sync', () => ({ getEventRequestsGoogleSheetsService: jest.fn(() => null) }));
jest.mock('../../server/services/email-notification-service', () => ({ EmailNotificationService: {} }));
jest.mock('../../server/services/email', () => ({ sendEmailOrThrow: jest.fn(), isEmailConfigured: () => false }));
jest.mock('../../server/services/assignee-directory', () => ({ loadAssigneeDirectory: jest.fn(), loadAssigneesByIds: jest.fn() }));
jest.mock('../../server/utils/geocoding', () => ({ geocodeAddress: jest.fn() }));
jest.mock('../../server/utils/geocode-event', () => ({ geocodeEventIfNeeded: jest.fn() }));
jest.mock('../../server/services/event-flags', () => ({ canWriteFlags: jest.fn(), FLAGS_READ_ONLY_ERROR: '', loadCommentEvent: jest.fn() }));

import {
  hubSignupBlockReason,
  normalizeIdList,
  normalizeRecipientAllocations,
  pickVolunteerUpdate,
} from '../../server/utils/assignment-input';
import legacyRouter from '../../server/routes/event-requests-legacy';
import volunteersRouter from '../../server/routes/event-requests/volunteers';
import hubRouter from '../../server/routes/volunteer-event-hub';

const event = (over: Record<string, unknown> = {}) => ({
  id: 7,
  status: 'scheduled',
  organizationName: 'Test Org',
  driversNeeded: 2,
  driverDetails: {},
  assignedVanDriverId: null,
  showOnVolunteerHub: true,
  deletedAt: null,
  ...over,
});

function appWith(path: string, router: any) {
  const a = express();
  a.use(express.json());
  a.use((req: any, _res, next) => {
    req.user = { id: 'user-1', role: 'admin', email: 'u@example.org', permissions: [] };
    next();
  });
  a.use(path, router);
  return a;
}

beforeEach(() => {
  jest.clearAllMocks();
  selectQueue.length = 0;
  mockStorage.updateEventRequest.mockImplementation(async (_id: number, u: any) => ({ ...event(), ...u }));
  mockStorage.updateEventVolunteer.mockImplementation(async (id: number, u: any) => ({ id, ...u }));
});

// ---------------------------------------------------------------------------
describe('normalizeIdList', () => {
  it('trims, drops blanks and duplicates, keeps order', () => {
    expect(normalizeIdList([' u1 ', 'u2', '', '  ', 'u1', 'u3', 'u2'], 'ids')).toEqual({ ok: true, value: ['u1', 'u2', 'u3'] });
  });

  it('stores numbers as text', () => {
    expect(normalizeIdList([12, '12', 'host:4'], 'ids')).toEqual({ ok: true, value: ['12', 'host:4'] });
  });

  it('treats null as an empty list', () => {
    expect(normalizeIdList(null, 'ids')).toEqual({ ok: true, value: [] });
  });

  it('refuses a string or objects', () => {
    expect(normalizeIdList('u1,u2', 'ids').ok).toBe(false);
    expect(normalizeIdList([{ id: 'u1' }], 'ids').ok).toBe(false);
  });
});

describe('normalizeRecipientAllocations', () => {
  const ok = (v: unknown) => normalizeRecipientAllocations(v);

  it('accepts whole, non-negative counts (numeric text too)', () => {
    const r = ok([
      { recipientId: 'recipient:1', recipientName: 'A', sandwichCount: 40 },
      { recipientId: 'recipient:2', recipientName: 'B', sandwichCount: '25' },
      { recipientId: 'recipient:3', recipientName: 'C', sandwichCount: 0 },
    ]);
    expect(r).toEqual({
      ok: true,
      value: [
        { recipientId: 'recipient:1', recipientName: 'A', sandwichCount: 40 },
        { recipientId: 'recipient:2', recipientName: 'B', sandwichCount: 25 },
        { recipientId: 'recipient:3', recipientName: 'C', sandwichCount: 0 },
      ],
    });
  });

  it.each([-5, 12.7, 'lots', NaN])('refuses a sandwich count of %p', (sandwichCount) => {
    expect(ok([{ recipientId: 'recipient:1', sandwichCount }]).ok).toBe(false);
  });

  it('refuses an entry with no recipient', () => {
    expect(ok([{ recipientId: '  ', sandwichCount: 5 }]).ok).toBe(false);
  });

  it('refuses the same recipient and type twice, allows different types', () => {
    expect(
      ok([
        { recipientId: 'recipient:1', sandwichCount: 5 },
        { recipientId: 'recipient:1', sandwichCount: 9 },
      ]).ok,
    ).toBe(false);
    expect(
      ok([
        { recipientId: 'recipient:1', sandwichCount: 5, sandwichType: 'pbj' },
        { recipientId: 'recipient:1', sandwichCount: 9, sandwichType: 'deli' },
      ]).ok,
    ).toBe(true);
  });
});

describe('hubSignupBlockReason', () => {
  const self = { isAssigningOther: false };
  const coordinator = { isAssigningOther: true };

  it('refuses a deleted event as not found', () => {
    expect(hubSignupBlockReason(event({ deletedAt: new Date() }), coordinator)?.status).toBe(404);
  });

  it.each(['cancelled', 'declined', 'non_event', 'new', 'in_process', 'standby', 'stalled'])(
    'refuses a %s event for everyone',
    (status) => {
      expect(hubSignupBlockReason(event({ status }), self)?.status).toBe(409);
      expect(hubSignupBlockReason(event({ status }), coordinator)?.status).toBe(409);
    },
  );

  it('lets a coordinator record a volunteer on a completed event, but not a self-signup', () => {
    expect(hubSignupBlockReason(event({ status: 'completed' }), coordinator)).toBeNull();
    expect(hubSignupBlockReason(event({ status: 'completed' }), self)?.status).toBe(409);
  });

  it('self-signups need the event on the hub', () => {
    expect(hubSignupBlockReason(event({ showOnVolunteerHub: false }), self)?.status).toBe(409);
    expect(hubSignupBlockReason(event(), self)).toBeNull();
  });
});

describe('pickVolunteerUpdate', () => {
  it('allows status and notes', () => {
    expect(pickVolunteerUpdate({ status: 'confirmed', notes: 'ok' })).toEqual({ ok: true, value: { status: 'confirmed', notes: 'ok' } });
  });

  it('refuses other fields, such as moving the volunteer to another event', () => {
    expect(pickVolunteerUpdate({ eventRequestId: 99 }).ok).toBe(false);
    expect(pickVolunteerUpdate({ role: 'supreme-overlord' }).ok).toBe(false);
  });

  it('refuses an unknown status', () => {
    expect(pickVolunteerUpdate({ status: 'vip' }).ok).toBe(false);
  });
});

// ---------------------------------------------------------------------------
describe('PATCH /api/event-requests/:id/drivers', () => {
  const app = () => appWith('/api/event-requests', legacyRouter);

  it('saves cleaned driver IDs, and counts drivers from the cleaned list', async () => {
    mockStorage.getEventRequestById.mockResolvedValue(event({ driversNeeded: 0 }));
    const res = await request(app())
      .patch('/api/event-requests/7/drivers')
      .send({ assignedDriverIds: ['u1', ' u1 ', '', 'u2'], tentativeDriverIds: ['u3', 'u3'] });
    expect(res.status).toBe(200);
    const saved = mockStorage.updateEventRequest.mock.calls[0][1];
    expect(saved.assignedDriverIds).toEqual(['u1', 'u2']);
    expect(saved.tentativeDriverIds).toEqual(['u3']);
    expect(Object.keys(saved.driverDetails)).toEqual(['u1', 'u2']);
    expect(saved.driversNeeded).toBe(2);
  });

  it('refuses a driver list sent as text', async () => {
    mockStorage.getEventRequestById.mockResolvedValue(event());
    const res = await request(app()).patch('/api/event-requests/7/drivers').send({ assignedDriverIds: 'u1,u2' });
    expect(res.status).toBe(400);
    expect(mockStorage.updateEventRequest).not.toHaveBeenCalled();
  });
});

describe('PATCH /api/event-requests/:id/recipients', () => {
  const app = () => appWith('/api/event-requests', legacyRouter);

  it('refuses a negative sandwich count', async () => {
    mockStorage.getEventRequestById.mockResolvedValue(event());
    const res = await request(app())
      .patch('/api/event-requests/7/recipients')
      .send({ recipientAllocations: [{ recipientId: 'recipient:1', recipientName: 'A', sandwichCount: -50 }] });
    expect(res.status).toBe(400);
    expect(mockStorage.updateEventRequest).not.toHaveBeenCalled();
  });

  it('saves de-duplicated recipient IDs', async () => {
    mockStorage.getEventRequestById.mockResolvedValue(event());
    const res = await request(app())
      .patch('/api/event-requests/7/recipients')
      .send({ assignedRecipientIds: ['recipient:1', 'recipient:1', 'host:2'] });
    expect(res.status).toBe(200);
    expect(mockStorage.updateEventRequest.mock.calls[0][1].assignedRecipientIds).toEqual(['recipient:1', 'host:2']);
  });
});

describe('PATCH /api/event-requests/volunteers/:volunteerId', () => {
  const app = () => appWith('/api/event-requests', volunteersRouter);

  it('refuses to move a volunteer to another event', async () => {
    const res = await request(app()).patch('/api/event-requests/volunteers/3').send({ eventRequestId: 99 });
    expect(res.status).toBe(400);
    expect(mockStorage.updateEventVolunteer).not.toHaveBeenCalled();
  });

  it('saves only status and notes', async () => {
    const res = await request(app()).patch('/api/event-requests/volunteers/3').send({ status: 'confirmed' });
    expect(res.status).toBe(200);
    expect(mockStorage.updateEventVolunteer).toHaveBeenCalledWith(3, { status: 'confirmed' });
  });
});

describe('POST /api/volunteer-hub/signup/:eventId', () => {
  const app = () => appWith('/api/volunteer-hub', hubRouter);
  const user = { id: 'user-1', email: 'u@example.org', firstName: 'Pat', lastName: 'Lee' };

  it('refuses a soft-deleted event', async () => {
    selectQueue.push([user], [event({ deletedAt: new Date() })]);
    const res = await request(app()).post('/api/volunteer-hub/signup/7').send({ role: 'general' });
    expect(res.status).toBe(404);
    expect(mockSelect).toHaveBeenCalledTimes(2);
    expect(mockDb.insert).not.toHaveBeenCalled();
  });

  it('refuses a cancelled event', async () => {
    selectQueue.push([user], [event({ status: 'cancelled' })]);
    const res = await request(app()).post('/api/volunteer-hub/signup/7').send({ role: 'general' });
    expect(res.status).toBe(409);
    expect(mockDb.insert).not.toHaveBeenCalled();
  });

  it('lets a scheduled hub event through to the next checks', async () => {
    selectQueue.push([user], [event()]);
    const res = await request(app()).post('/api/volunteer-hub/signup/7').send({ role: 'general' });
    expect(res.status).not.toBe(409);
    expect(mockSelect.mock.calls.length).toBeGreaterThan(2);
  });
});
