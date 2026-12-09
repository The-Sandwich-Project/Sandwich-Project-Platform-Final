/**
 * Value rules for event requests and event volunteers
 * (docs/validation-audit/event-forms.md: EF-02 to EF-08, EF-12, EF-14).
 *
 * Every rule rejects a bad value AND still accepts a good or empty one, so a
 * partly filled form keeps saving. Rules comparing two fields live in
 * eventRequestCrossFieldIssues (a whole-object refine would break
 * eventRequestPatchSchema's .partial()).
 */
import express from 'express';
import request from 'supertest';

const mockStorage = { createEventRequest: jest.fn() };
const quiet = { log: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
jest.mock('../../server/storage-wrapper', () => ({ storage: mockStorage }));
jest.mock('../../server/db', () => ({ db: {} }));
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

import {
  insertEventRequestSchema,
  insertEventVolunteerSchema,
  eventRequestCrossFieldIssues,
  isWebLink,
} from '@shared/schema';
import { eventRequestPatchSchema } from '@shared/event-request-patch';
import legacyRouter from '../../server/routes/event-requests-legacy';

const base = (over: Record<string, unknown> = {}) => ({ externalId: `t-${Math.random()}`, ...over });
const ok = (over: Record<string, unknown>) => insertEventRequestSchema.safeParse(base(over)).success;

describe('EF-08 status on create must be a known value', () => {
  it('rejects an unknown status', () => {
    expect(ok({ status: 'party_time' })).toBe(false);
  });
  it('accepts known statuses, trims spaces, and treats blank as "not sent"', () => {
    expect(ok({ status: 'new' })).toBe(true);
    expect(ok({ status: 'completed' })).toBe(true);
    const parsed = insertEventRequestSchema.parse(base({ status: ' scheduled ' }));
    expect(parsed.status).toBe('scheduled');
    expect(insertEventRequestSchema.parse(base({ status: '' })).status).toBeUndefined();
  });
});

describe('EF-02 / EF-14 counts are whole numbers, not negative', () => {
  it.each([
    'estimatedSandwichCount',
    'estimatedSandwichCountMin',
    'estimatedSandwichCountMax',
    'actualSandwichCount',
    'driversNeeded',
    'volunteersNeeded',
  ])('%s rejects -5 and 12.7, accepts 0, 200 and null', (field) => {
    expect(ok({ [field]: -5 })).toBe(false);
    expect(ok({ [field]: 12.7 })).toBe(false);
    expect(ok({ [field]: 0 })).toBe(true);
    expect(ok({ [field]: 200 })).toBe(true);
    expect(ok({ [field]: null })).toBe(true);
  });
  it('speakersNeeded still accepts text like "3", but not "-3"', () => {
    expect(insertEventRequestSchema.parse(base({ speakersNeeded: '3' })).speakersNeeded).toBe(3);
    expect(ok({ speakersNeeded: '-3' })).toBe(false);
    expect(ok({ speakersNeeded: -1 })).toBe(false);
  });
});

describe('EF-04 attendance is whole and not negative', () => {
  it.each(['actualAttendance', 'estimatedAttendance', 'attendanceAdults', 'attendanceTeens', 'attendanceKids'])(
    '%s rejects -1 and 2.5, accepts 0 and 40',
    (field) => {
      expect(ok({ [field]: -1 })).toBe(false);
      expect(ok({ [field]: 2.5 })).toBe(false);
      expect(ok({ [field]: 0 })).toBe(true);
      expect(ok({ [field]: 40 })).toBe(true);
    }
  );
});

describe('EF-05 event times must be readable', () => {
  it('rejects nonsense', () => {
    expect(ok({ eventStartTime: '99:99 banana' })).toBe(false);
    expect(ok({ eventEndTime: '25:00' })).toBe(false);
  });
  it('accepts the formats the app and the sheets use, and empty', () => {
    for (const t of ['13:30', '09:00', '1:30 PM', '1pm', '9 am', '12:00:00', '', null]) {
      expect(ok({ eventStartTime: t })).toBe(true);
    }
  });
});

describe('EF-06 coordinates must be numbers in range', () => {
  it('rejects words and out-of-range values', () => {
    expect(ok({ latitude: 'north' })).toBe(false);
    expect(ok({ longitude: 'left' })).toBe(false);
    expect(ok({ latitude: '91' })).toBe(false);
    expect(ok({ longitude: '-181' })).toBe(false);
  });
  it('accepts real coordinates and empty', () => {
    expect(ok({ latitude: '33.7490', longitude: '-84.3880' })).toBe(true);
    expect(ok({ latitude: null, longitude: '' })).toBe(true);
  });
});

describe('EF-07 social media link must be a web link', () => {
  it('rejects text that is not a link', () => {
    expect(ok({ socialMediaPostLink: 'not a url' })).toBe(false);
    expect(ok({ socialMediaPostLink: 'javascript:alert(1)' })).toBe(false);
  });
  it('accepts links with or without https://, and empty', () => {
    expect(ok({ socialMediaPostLink: 'https://www.instagram.com/p/abc123/' })).toBe(true);
    expect(ok({ socialMediaPostLink: 'instagram.com/p/abc123' })).toBe(true);
    expect(ok({ socialMediaPostLink: '' })).toBe(true);
    expect(isWebLink('localhost')).toBe(false);
  });
});

describe('EF-03 / EF-04 / EF-05 rules comparing two fields', () => {
  it('flags estimate min above max', () => {
    expect(eventRequestCrossFieldIssues({ estimatedSandwichCountMin: 900, estimatedSandwichCountMax: 100 })).toEqual([
      expect.objectContaining({ path: 'estimatedSandwichCountMax' }),
    ]);
    expect(eventRequestCrossFieldIssues({ estimatedSandwichCountMin: 100, estimatedSandwichCountMax: 900 })).toEqual([]);
  });
  it('flags an attendance breakdown larger than the total', () => {
    expect(eventRequestCrossFieldIssues({ actualAttendance: 50, attendanceAdults: 40, attendanceKids: 30 })).toHaveLength(1);
    expect(eventRequestCrossFieldIssues({ actualAttendance: 70, attendanceAdults: 40, attendanceKids: 30 })).toEqual([]);
    expect(eventRequestCrossFieldIssues({ attendanceAdults: 40 })).toEqual([]); // no total yet
  });
  it('flags an end time before the start time, in any readable format', () => {
    expect(eventRequestCrossFieldIssues({ eventStartTime: '14:00', eventEndTime: '10:00' })).toHaveLength(1);
    expect(eventRequestCrossFieldIssues({ eventStartTime: '2 pm', eventEndTime: '10:00 AM' })).toHaveLength(1);
    expect(eventRequestCrossFieldIssues({ eventStartTime: '10:00 AM', eventEndTime: '2 pm' })).toEqual([]);
    expect(eventRequestCrossFieldIssues({ eventStartTime: '10:00', eventEndTime: null })).toEqual([]);
  });
});

describe('the patch schema is still built from the insert schema', () => {
  it('eventRequestPatchSchema (.partial()) still works and carries the rules', () => {
    expect(eventRequestPatchSchema.safeParse({}).success).toBe(true);
    expect(eventRequestPatchSchema.safeParse({ estimatedSandwichCount: -5 }).success).toBe(false);
    expect(eventRequestPatchSchema.safeParse({ planningNotes: 'hi' }).success).toBe(true);
  });
});

describe('EF-12 event volunteer role, status and email', () => {
  const v = (over: Record<string, unknown>) =>
    insertEventVolunteerSchema.safeParse({ eventRequestId: 1, role: 'general', ...over }).success;
  it('rejects an unknown role or status, and a malformed email', () => {
    expect(v({ role: 'supreme-overlord' })).toBe(false);
    expect(v({ status: 'whatever' })).toBe(false);
    expect(v({ volunteerEmail: 'not-an-email' })).toBe(false);
  });
  it('accepts the real roles and statuses, and an empty email', () => {
    expect(v({ role: 'driver', status: 'pending' })).toBe(true);
    expect(v({ role: 'general', status: 'assigned', volunteerEmail: 'pat@example.org' })).toBe(true);
    expect(v({ volunteerEmail: '' })).toBe(true);
    expect(v({ volunteerEmail: null })).toBe(true);
  });
});

describe('POST /api/event-requests (staff create) applies the rules', () => {
  const app = () => {
    const a = express();
    a.use(express.json());
    a.use((req: any, _res, next) => {
      req.user = { id: 'user-1', role: 'admin', email: 'u@example.org' };
      next();
    });
    a.use('/api/event-requests', legacyRouter);
    return a;
  };
  beforeEach(() => {
    jest.clearAllMocks();
    mockStorage.createEventRequest.mockImplementation(async (d: any) => ({ id: 1, ...d }));
  });

  it('refuses a negative sandwich count with a field-specific message', async () => {
    const res = await request(app()).post('/api/event-requests').send({ organizationName: 'Org', estimatedSandwichCount: -500 });
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/estimatedSandwichCount/);
    expect(mockStorage.createEventRequest).not.toHaveBeenCalled();
  });

  it('refuses an end time before the start time', async () => {
    const res = await request(app())
      .post('/api/event-requests')
      .send({ organizationName: 'Org', eventStartTime: '14:00', eventEndTime: '10:00' });
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/eventEndTime/);
    expect(mockStorage.createEventRequest).not.toHaveBeenCalled();
  });

  it('still creates a blank manual entry, and a normal one', async () => {
    expect((await request(app()).post('/api/event-requests').send({})).status).toBeLessThan(400);
    const res = await request(app()).post('/api/event-requests').send({
      organizationName: 'Org',
      status: 'new',
      estimatedSandwichCount: 300,
      eventStartTime: '10:00',
      eventEndTime: '12:00',
      driversNeeded: 1,
      volunteersNeeded: 0,
    });
    expect(res.status).toBeLessThan(400);
    expect(mockStorage.createEventRequest).toHaveBeenCalledTimes(2);
  });
});
