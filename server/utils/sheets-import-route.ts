import { Router, type RequestHandler } from 'express';

/**
 * The Google Sheets Apps Script posts rows to these event-request routes:
 *   POST /import-from-sheets
 *   POST /import-from-sheets/preview-update
 *   POST /import-from-sheets/apply-update
 * It has no login session. Each route checks a shared API key instead
 * (validateSheetsApiKey in event-requests-legacy.ts). Every other
 * event-request route needs a signed-in user.
 */
export const SHEETS_IMPORT_PATH = '/import-from-sheets';

/** True for the API-key routes above. Paths are relative to /api/event-requests. */
export function isSheetsImportRequest(method: string, path: string): boolean {
  if (method.toUpperCase() !== 'POST') return false;
  // Express matches routes case-insensitively and ignores a trailing slash.
  const p = path.toLowerCase();
  return p === SHEETS_IMPORT_PATH || p.startsWith(`${SHEETS_IMPORT_PATH}/`);
}

/**
 * Runs `handlers` only for the sheet-import routes; any other request goes
 * straight on to the next mount (the session-protected one).
 *
 * This replaces a mount that tried to do the same with `next('route')`.
 * Inside router.use, Express treats next('route') as plain next(), so every
 * request reached the event-request routes without a login, and routes with
 * no auth check of their own were public.
 */
export function onlySheetsImportRequests(...handlers: RequestHandler[]): RequestHandler {
  const inner = Router();
  inner.use(...handlers);
  return (req, res, next) => {
    if (!isSheetsImportRequest(req.method, req.path)) return next();
    return inner(req, res, next);
  };
}
