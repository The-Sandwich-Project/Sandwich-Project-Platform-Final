import express from 'express';
import request from 'supertest';

// In-memory users, keyed by id. Reset before each test.
const users = new Map<string, any>();

jest.mock('../auth', () => ({
  isAuthenticated: (req: any, res: any, next: any) => {
    const id = req.header('x-test-user');
    const user = id ? users.get(id) : undefined;
    if (!user) return res.status(401).json({ error: 'not signed in' });
    req.user = user;
    next();
  },
}));

jest.mock('../storage-wrapper', () => ({
  storage: {
    getUserById: jest.fn(async (id: string) => users.get(id) ?? null),
    updateUser: jest.fn(async (id: string, patch: any) => {
      const updated = { ...users.get(id), ...patch };
      users.set(id, updated);
      return updated;
    }),
  },
}));

const sendConfirmationSMS = jest.fn(async () => ({ success: true, message: 'ok' }));
const sendWelcomeSMS = jest.fn(async () => ({ success: true, message: 'ok' }));
let nextCode = '111111';
jest.mock('../sms-service', () => ({
  generateVerificationCode: () => nextCode,
  sendConfirmationSMS: (...args: any[]) => (sendConfirmationSMS as any)(...args),
  sendWelcomeSMS: (...args: any[]) => (sendWelcomeSMS as any)(...args),
  submitTollFreeVerification: jest.fn(),
  checkTollFreeVerificationStatus: jest.fn(),
}));

// Same compare-and-set as the real SQL: only a still-pending consent with
// the same code can be confirmed (checked against Postgres by hand).
jest.mock('../services/sms-consent-confirm', () => ({
  claimSmsConfirmation: jest.fn(async (id: string, code: string, metadata: any) => {
    const consent = users.get(id)?.metadata?.smsConsent || {};
    if (consent.status !== 'pending_confirmation' || (consent.verificationCode ?? null) !== (code ?? null)) {
      return false;
    }
    users.set(id, { ...users.get(id), metadata, smsAlertsEnabled: true });
    return true;
  }),
}));

jest.mock('../db', () => ({ db: {} }));
jest.mock('../notification-service', () => ({ NotificationService: {} }));
jest.mock('../sms-providers/replit-twilio-connector', () => ({ getTwilioAuthToken: jest.fn() }));
jest.mock('../services/sms-collection-parser', () => ({
  parseCollectionSMS: jest.fn(),
  generateConfirmationMessage: jest.fn(),
}));
jest.mock('../services/application-error-logger', () => ({ logApplicationError: jest.fn() }));

// eslint-disable-next-line import/first
import { smsUserRoutes } from '../routes/sms-users';

const app = express();
app.use(express.json());
app.use('/api', smsUserRoutes);

const ADMIN = 'admin-1';
const VOLUNTEER = 'vol-1';
const TARGET = 'target-1';

beforeEach(() => {
  users.clear();
  users.set(ADMIN, {
    id: ADMIN,
    email: 'admin@example.org',
    firstName: 'Ada',
    lastName: 'Admin',
    role: 'admin',
    permissions: ['USERS_EDIT'],
    isActive: true,
    metadata: {},
  });
  users.set(VOLUNTEER, {
    id: VOLUNTEER,
    email: 'vol@example.org',
    role: 'volunteer',
    permissions: [],
    isActive: true,
    metadata: {},
  });
  users.set(TARGET, {
    id: TARGET,
    email: 'target@example.org',
    firstName: 'Tess',
    role: 'host',
    permissions: [],
    isActive: true,
    metadata: { somethingElse: 'kept' },
  });
  nextCode = '111111';
  sendConfirmationSMS.mockClear();
  sendWelcomeSMS.mockClear();
});

describe('admin SMS verification for another user', () => {
  it('refuses users without USERS_EDIT', async () => {
    const res = await request(app)
      .post(`/api/users/${TARGET}/sms-send-code`)
      .set('x-test-user', VOLUNTEER)
      .send({ phoneNumber: '(404) 555-0100', campaignTypes: ['hosts'] });
    expect(res.status).toBe(403);
    expect(sendConfirmationSMS).not.toHaveBeenCalled();

    const confirm = await request(app)
      .post(`/api/users/${TARGET}/sms-confirm-code`)
      .set('x-test-user', VOLUNTEER)
      .send({ verificationCode: '111111' });
    expect(confirm.status).toBe(403);
  });

  it('texts the target user a code and marks them pending, without exposing the code', async () => {
    const res = await request(app)
      .post(`/api/users/${TARGET}/sms-send-code`)
      .set('x-test-user', ADMIN)
      .send({ phoneNumber: '(404) 555-0100', campaignTypes: ['events', 'hosts'] });

    expect(res.status).toBe(200);
    expect(JSON.stringify(res.body)).not.toContain('111111');
    // The code text names every campaign they're being signed up for
    expect(sendConfirmationSMS).toHaveBeenCalledWith('+14045550100', '111111', 0, ['events', 'hosts']);

    const consent = users.get(TARGET).metadata.smsConsent;
    expect(consent).toMatchObject({
      status: 'pending_confirmation',
      phoneNumber: '+14045550100',
      displayPhone: '(404) 555-0100',
      verificationCode: '111111',
      campaignType: 'events',
      campaignTypes: ['events', 'hosts'],
      codeSentById: ADMIN,
      codeSentByName: 'Ada Admin',
    });
    expect(users.get(TARGET).metadata.somethingElse).toBe('kept');
    // The admin's own record is untouched
    expect(users.get(ADMIN).metadata.smsConsent).toBeUndefined();
  });

  it('rejects a bad phone number and an empty campaign list', async () => {
    const badPhone = await request(app)
      .post(`/api/users/${TARGET}/sms-send-code`)
      .set('x-test-user', ADMIN)
      .send({ phoneNumber: '555-0100', campaignTypes: ['hosts'] });
    expect(badPhone.status).toBe(400);

    const noCampaign = await request(app)
      .post(`/api/users/${TARGET}/sms-send-code`)
      .set('x-test-user', ADMIN)
      .send({ phoneNumber: '4045550100', campaignTypes: [] });
    expect(noCampaign.status).toBe(400);
    expect(sendConfirmationSMS).not.toHaveBeenCalled();
  });

  it('confirms with the code the user reads back, and records who entered it', async () => {
    await request(app)
      .post(`/api/users/${TARGET}/sms-send-code`)
      .set('x-test-user', ADMIN)
      .send({ phoneNumber: '4045550100', campaignTypes: ['hosts'] });

    const wrong = await request(app)
      .post(`/api/users/${TARGET}/sms-confirm-code`)
      .set('x-test-user', ADMIN)
      .send({ verificationCode: '999999' });
    expect(wrong.status).toBe(400);
    expect(users.get(TARGET).metadata.smsConsent.status).toBe('pending_confirmation');

    const right = await request(app)
      .post(`/api/users/${TARGET}/sms-confirm-code`)
      .set('x-test-user', ADMIN)
      .send({ verificationCode: ' 111111 ' });
    expect(right.status).toBe(200);

    const target = users.get(TARGET);
    expect(target.smsAlertsEnabled).toBe(true);
    expect(target.metadata.smsConsent).toMatchObject({
      status: 'confirmed',
      enabled: true,
      confirmationMethod: 'admin_entered_code',
      confirmedById: ADMIN,
      confirmedByName: 'Ada Admin',
    });
    expect(target.metadata.smsConsent.verificationCode).toBeUndefined();
    expect(target.metadata.smsConsent.welcomeSmsSentAt).toBeDefined();
    expect(sendWelcomeSMS).toHaveBeenCalledWith('+14045550100', ['hosts']);
  });

  it('welcomes a user to every campaign they confirmed, not just the first', async () => {
    await request(app)
      .post(`/api/users/${TARGET}/sms-send-code`)
      .set('x-test-user', ADMIN)
      .send({ phoneNumber: '4045550100', campaignTypes: ['events', 'hosts'] });
    const res = await request(app)
      .post(`/api/users/${TARGET}/sms-confirm-code`)
      .set('x-test-user', ADMIN)
      .send({ verificationCode: '111111' });
    expect(res.status).toBe(200);
    expect(sendWelcomeSMS).toHaveBeenCalledWith('+14045550100', ['events', 'hosts']);
  });

  it('rejects an expired code', async () => {
    await request(app)
      .post(`/api/users/${TARGET}/sms-send-code`)
      .set('x-test-user', ADMIN)
      .send({ phoneNumber: '4045550100', campaignTypes: ['hosts'] });
    users.get(TARGET).metadata.smsConsent.verificationCodeExpiry = new Date(
      Date.now() - 1000
    ).toISOString();

    const res = await request(app)
      .post(`/api/users/${TARGET}/sms-confirm-code`)
      .set('x-test-user', ADMIN)
      .send({ verificationCode: '111111' });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/expired/);
  });

  it('404s for an unknown user', async () => {
    const res = await request(app)
      .post('/api/users/nobody/sms-send-code')
      .set('x-test-user', ADMIN)
      .send({ phoneNumber: '4045550100', campaignTypes: ['hosts'] });
    expect(res.status).toBe(404);
  });
});

describe('self-service opt-in still works the same', () => {
  it('sends a code to the signed-in user and confirms it', async () => {
    const optIn = await request(app)
      .post('/api/users/sms-opt-in')
      .set('x-test-user', TARGET)
      .send({ phoneNumber: '4045550100', consent: true, category: 'events' });
    expect(optIn.status).toBe(200);
    expect(optIn.body.message).toMatch(/Confirmation SMS sent/);
    expect(users.get(TARGET).metadata.smsConsent).toMatchObject({
      status: 'pending_confirmation',
      campaignType: 'events',
      campaignTypes: ['events'],
    });
    expect(users.get(TARGET).metadata.smsConsent.codeSentById).toBeUndefined();

    const confirm = await request(app)
      .post('/api/users/sms-confirm')
      .set('x-test-user', TARGET)
      .send({ verificationCode: '111111' });
    expect(confirm.status).toBe(200);
    expect(users.get(TARGET).metadata.smsConsent).toMatchObject({
      status: 'confirmed',
      confirmationMethod: 'verification_code',
    });
    expect(users.get(TARGET).metadata.smsConsent.confirmedById).toBeUndefined();
  });

  it('still requires consent', async () => {
    const res = await request(app)
      .post('/api/users/sms-opt-in')
      .set('x-test-user', TARGET)
      .send({ phoneNumber: '4045550100', consent: false });
    expect(res.status).toBe(400);
    expect(sendConfirmationSMS).not.toHaveBeenCalled();
  });
});

describe('pending code is not shown to admins', () => {
  it('redactSmsVerificationCode drops the code and keeps everything else', () => {
    const { redactSmsVerificationCode } = require('../utils/redact-sms-verification');
    const user = {
      id: 'x',
      metadata: {
        other: 1,
        smsConsent: { status: 'pending_confirmation', verificationCode: '111111', phoneNumber: '+1' },
      },
    };
    const out = redactSmsVerificationCode(user);
    expect(out.metadata.smsConsent).toEqual({ status: 'pending_confirmation', phoneNumber: '+1' });
    expect(out.metadata.other).toBe(1);
    // The stored record is not changed
    expect(user.metadata.smsConsent.verificationCode).toBe('111111');
    expect(redactSmsVerificationCode({ id: 'y', metadata: null })).toEqual({ id: 'y', metadata: null });
  });
});

describe('only one welcome text per confirmation', () => {
  async function sendCode() {
    await request(app)
      .post(`/api/users/${TARGET}/sms-send-code`)
      .set('x-test-user', ADMIN)
      .send({ phoneNumber: '4045550100', campaignTypes: ['hosts'] });
  }

  it('two confirms at the same moment both succeed but send one welcome text', async () => {
    await sendCode();
    // Hold both requests at the save step until both have read "pending",
    // which is the race that used to send two welcome texts.
    const { claimSmsConfirmation } = require('../services/sms-consent-confirm');
    const realClaim = claimSmsConfirmation.getMockImplementation();
    let arrived = 0;
    let release: () => void = () => {};
    const bothRead = new Promise<void>((r) => (release = r));
    claimSmsConfirmation.mockImplementation(async (...args: any[]) => {
      arrived += 1;
      if (arrived === 2) release();
      await bothRead;
      return realClaim(...args);
    });
    const confirm = () =>
      request(app)
        .post(`/api/users/${TARGET}/sms-confirm-code`)
        .set('x-test-user', ADMIN)
        .send({ verificationCode: '111111' });
    const [a, b] = await Promise.all([confirm(), confirm()]);
    claimSmsConfirmation.mockImplementation(realClaim);
    expect(arrived).toBe(2);
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    expect(sendWelcomeSMS).toHaveBeenCalledTimes(1);
    expect(users.get(TARGET).metadata.smsConsent.status).toBe('confirmed');
  });

  it('refuses a code that was replaced by a newer one while it was being checked', async () => {
    await sendCode();
    const { storage } = require('../storage-wrapper');
    const realGet = storage.getUserById.getMockImplementation();
    // Hand back the old pending record, as if a new code was sent just after it was read
    const stale = JSON.parse(JSON.stringify(users.get(TARGET)));
    users.get(TARGET).metadata.smsConsent.verificationCode = '222222';
    storage.getUserById.mockImplementationOnce(async () => stale);

    const res = await request(app)
      .post(`/api/users/${TARGET}/sms-confirm-code`)
      .set('x-test-user', ADMIN)
      .send({ verificationCode: '111111' });
    storage.getUserById.mockImplementation(realGet);

    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/no longer valid/);
    expect(sendWelcomeSMS).not.toHaveBeenCalled();
    expect(users.get(TARGET).metadata.smsConsent.status).toBe('pending_confirmation');
  });
});
