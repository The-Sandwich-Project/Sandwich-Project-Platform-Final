/**
 * Every route in the event-request routers and the core router must name its
 * auth check in its own declaration, or be listed below with a reason.
 *
 * Why per route: /api/event-requests used to be mounted once without a login
 * check (for the Google Sheets import), so for years a route was only safe if
 * it checked auth itself. GET /orgs-catalog-test didn't, and was public.
 */
import fs from 'fs';
import path from 'path';

const ROOT = path.resolve(__dirname, '../..');
const EVENT_REQUEST_DIR = 'server/routes/event-requests';
const FILES = [
  'server/routes/event-requests-legacy.ts',
  'server/routes/core/index.ts',
  ...fs
    .readdirSync(path.join(ROOT, EVENT_REQUEST_DIR))
    .filter((f) => f.endsWith('.ts') && f !== 'index.ts')
    .map((f) => `${EVENT_REQUEST_DIR}/${f}`),
];

// Middleware names that count as an auth check.
const AUTH = /\b(isAuthenticated|requireAuth|requirePermission|requireAdmin|requireRole|validateSheetsApiKey)\b/;

// Routes allowed without an auth middleware: "METHOD path @ file" -> reason.
const ALLOWED: Record<string, string> = {
  'GET /health @ server/routes/core/index.ts': 'public deployment health check',
  'POST /check-duplicates @ server/routes/event-requests/organizations.ts':
    'checks req.user and EVENT_REQUESTS_VIEW in the handler',
  'GET /organizations/all @ server/routes/event-requests/organizations.ts':
    'checks req.user and EVENT_REQUESTS_VIEW in the handler',
  'POST /organizations @ server/routes/event-requests/organizations.ts':
    'checks req.user and a permission in the handler',
};

/** Each route's declaration up to its handler: `router.get('/x', mw1, mw2, async (req, res) =>`. */
export function routesWithoutAuth(file: string, source: string): string[] {
  const found: string[] = [];
  const re = /router\.(get|post|put|patch|delete)\(\s*['"`]([^'"`]+)['"`]/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(source))) {
    const rest = source.slice(re.lastIndex, re.lastIndex + 800);
    const handlerAt = rest.search(/async\s*\(|\(\s*req\b/);
    const middleware = rest.slice(0, handlerAt < 0 ? 200 : handlerAt);
    if (!AUTH.test(middleware)) found.push(`${m[1].toUpperCase()} ${m[2]} @ ${file}`);
  }
  return found;
}

describe('event-request and core routes declare an auth check', () => {
  const unprotected = FILES.flatMap((f) =>
    routesWithoutAuth(f, fs.readFileSync(path.join(ROOT, f), 'utf8'))
  );

  it('every route has auth middleware or an allow-list entry with a reason', () => {
    expect(unprotected.filter((r) => !(r in ALLOWED))).toEqual([]);
  });

  it('the allow-list has no stale entries', () => {
    expect(Object.keys(ALLOWED).filter((r) => !unprotected.includes(r))).toEqual([]);
  });

  it('detects a route without auth (self-check)', () => {
    const src = `
      router.get('/open', async (req, res) => res.json([]));
      router.get(
        '/closed',
        isAuthenticated,
        requirePermission('X'),
        async (req, res) => res.json([])
      );`;
    expect(routesWithoutAuth('x.ts', src)).toEqual(['GET /open @ x.ts']);
  });
});
