/**
 * Routes that answered without a login:
 *  - Every /api/event-requests route was reachable through the sheet-import
 *    mount, whose `next('route')` didn't skip anything (Express treats it as
 *    next() inside router.use). Routes with no auth check of their own, like
 *    GET /orgs-catalog-test (every organization's contact email and phone),
 *    were public.
 *  - The core monitoring routes (/api/monitoring/*, /api/system/health,
 *    /api/project-data/status) had no auth middleware, so anyone could read
 *    them or trigger the weekly-monitoring email with POST /check-now.
 */
import express, { Router, type RequestHandler } from 'express';
import request from 'supertest';

// The logging/sanitizing middleware stack pulls in the database; these tests
// are about auth, so it's replaced by pass-throughs. isAuthenticated is real.
jest.mock('../../server/middleware', () => {
  const pass = (_req: any, _res: any, next: any) => next();
  return {
    createPublicMiddleware: () => [pass],
    createStandardMiddleware: () => [pass],
    createErrorHandler: () => (err: any, _req: any, res: any, _next: any) =>
      res.status(500).json({ error: String(err) }),
  };
});
const mockGetUser = jest.fn();
jest.mock('../../server/storage', () => ({
  storage: { getUser: (...a: any[]) => mockGetUser(...a) },
}));
const mockRunWeeklyMonitoring = jest.fn();
jest.mock('../../server/weekly-monitoring', () => ({
  runWeeklyMonitoring: (...a: any[]) => mockRunWeeklyMonitoring(...a),
}));
jest.mock('../../server/services/core', () => ({
  CoreService: {
    getBasicHealth: () => ({ status: 'ok' }),
    getSystemHealth: () => ({ status: 'healthy' }),
    getWeeklyMonitoringStatus: async () => [{ location: 'Alpharetta', hasSubmitted: false }],
    getMonitoringStats: async () => ({ submitted: 1 }),
    getProjectDataStatus: async () => ({ status: 'ok' }),
  },
}));
jest.mock('../../server/utils/production-safe-logger', () => ({
  logger: { log: jest.fn(), warn: jest.fn(), error: jest.fn(), info: jest.fn(), debug: jest.fn() },
}));

import coreRouter from '../../server/routes/core';
import {
  isSheetsImportRequest,
  onlySheetsImportRequests,
} from '../../server/utils/sheets-import-route';

const SIGNED_IN = { id: 'u1', email: 'staff@example.org', role: 'admin', permissions: [] };

beforeEach(() => {
  delete process.env.APP_ENV; // dev mode would sign every request in
  mockGetUser.mockReset().mockResolvedValue(SIGNED_IN);
  mockRunWeeklyMonitoring.mockReset().mockResolvedValue(undefined);
});

/** Stands in for the session: `signedIn` puts a user on the request. */
function withSession(signedIn: boolean): RequestHandler {
  return (req: any, _res, next) => {
    req.session = signedIn ? { user: SIGNED_IN } : {};
    next();
  };
}

describe('core monitoring routes need a login', () => {
  function app(signedIn: boolean) {
    const a = express();
    a.use(express.json());
    a.use(withSession(signedIn));
    a.use('/api', coreRouter);
    return a;
  }

  it.each([
    ['get', '/api/system/health'],
    ['get', '/api/monitoring/weekly-status'],
    ['get', '/api/monitoring/weekly-status/2'],
    ['get', '/api/monitoring/stats'],
    ['post', '/api/monitoring/check-now'],
    ['get', '/api/project-data/status'],
  ] as const)('%s %s: 401 without a login, 200 with one', async (method, path) => {
    const anon = await request(app(false))[method](path);
    expect(anon.status).toBe(401);

    const staff = await request(app(true))[method](path);
    expect(staff.status).toBe(200);
  });

  it('check-now without a login does not send the monitoring email', async () => {
    await request(app(false)).post('/api/monitoring/check-now');
    expect(mockRunWeeklyMonitoring).not.toHaveBeenCalled();

    await request(app(true)).post('/api/monitoring/check-now');
    expect(mockRunWeeklyMonitoring).toHaveBeenCalledTimes(1);
  });

  it('/api/health stays public (deployment health checks)', async () => {
    const res = await request(app(false)).get('/api/health');
    expect(res.status).toBe(200);
  });
});

describe('sheet-import mount', () => {
  // A stand-in for the event-requests router: one API-key route like the
  // real /import-from-sheets routes, and one route with no auth of its own,
  // like the old /orgs-catalog-test.
  const apiKey: RequestHandler = (req, res, next) =>
    req.headers['x-api-key'] === 'sheet-key' ? next() : res.status(401).json({ error: 'bad key' });
  function eventRequestsRouter() {
    const r = Router();
    r.post('/import-from-sheets', apiKey, (_req, res) => res.json({ imported: true }));
    r.post('/import-from-sheets/preview-update', apiKey, (_req, res) => res.json({ preview: true }));
    r.post('/import-from-sheets/apply-update', apiKey, (_req, res) => res.json({ applied: true }));
    r.get('/unprotected', (_req, res) => res.json({ contacts: ['someone@example.org'] }));
    return r;
  }
  const requireLogin: RequestHandler = (req: any, res, next) =>
    req.session?.user ? next() : res.status(401).json({ message: 'Authentication required' });

  /** Mirrors routes/index.ts: the sheet-import mount, then the login-protected mount. */
  function app(sheetMount: RequestHandler[]) {
    const a = express();
    a.use(express.json());
    a.use(withSession(false));
    a.use('/api/event-requests', ...sheetMount);
    a.use('/api/event-requests', requireLogin, eventRequestsRouter());
    return a;
  }
  const fixed = () => app([onlySheetsImportRequests(eventRequestsRouter())]);

  it("the old mount's next('route') let every request through without a login", async () => {
    const oldMount: RequestHandler[] = [
      (req, _res, next) =>
        req.path === '/import-from-sheets' && req.method === 'POST' ? next() : next('route'),
      eventRequestsRouter(),
    ];
    const res = await request(app(oldMount)).get('/api/event-requests/unprotected');
    expect(res.status).toBe(200); // this is the bug the new mount fixes
  });

  it('other event-request routes now need a login', async () => {
    const res = await request(fixed()).get('/api/event-requests/unprotected');
    expect(res.status).toBe(401);
    expect(res.body.contacts).toBeUndefined();
  });

  it.each(['/import-from-sheets', '/import-from-sheets/preview-update', '/import-from-sheets/apply-update'])(
    'the Apps Script can still POST %s with the API key and no login',
    async (path) => {
      const ok = await request(fixed()).post(`/api/event-requests${path}`).set('x-api-key', 'sheet-key');
      expect(ok.status).toBe(200);
      const noKey = await request(fixed()).post(`/api/event-requests${path}`);
      expect(noKey.status).toBe(401);
    }
  );
});

describe('isSheetsImportRequest', () => {
  it('is true only for POSTs under /import-from-sheets', () => {
    expect(isSheetsImportRequest('POST', '/import-from-sheets')).toBe(true);
    expect(isSheetsImportRequest('post', '/Import-From-Sheets/')).toBe(true);
    expect(isSheetsImportRequest('POST', '/import-from-sheets/apply-update')).toBe(true);
    expect(isSheetsImportRequest('GET', '/import-from-sheets')).toBe(false);
    expect(isSheetsImportRequest('POST', '/import-from-sheets-other')).toBe(false);
    expect(isSheetsImportRequest('POST', '/orgs-catalog-test')).toBe(false);
    expect(isSheetsImportRequest('POST', '/123')).toBe(false);
  });
});
