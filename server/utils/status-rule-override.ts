import { AuditLogger } from '../audit-logger';
import { logger } from './production-safe-logger';
import type { StatusChangeError } from './status-change-validation';

/** audit_logs.action for a status change saved despite a broken rule. */
export const STATUS_RULE_OVERRIDE_ACTION = 'STATUS_RULE_OVERRIDE';

/**
 * Records that someone saved a status change that broke a rule (e.g.
 * scheduled with no date). One audit_logs row per override, so they can be
 * listed and followed up: action = STATUS_RULE_OVERRIDE, table event_requests.
 */
export async function recordStatusOverride(args: {
  eventId: number | string;
  fromStatus: string | null | undefined;
  toStatus: string;
  warning: StatusChangeError;
  path: string;
  userId?: string | null;
  ipAddress?: string | null;
  userAgent?: string | null;
  sessionId?: string | null;
}): Promise<void> {
  const { eventId, fromStatus, toStatus, warning, path, ...context } = args;
  logger.warn(
    `[status override] event ${eventId}: ${fromStatus ?? '(none)'} → ${toStatus} saved despite ${warning.error} (${path}) by ${context.userId ?? 'unknown'}`,
  );
  await AuditLogger.log(
    STATUS_RULE_OVERRIDE_ACTION,
    'event_requests',
    String(eventId),
    { status: fromStatus ?? null },
    { status: toStatus, rule: warning.error, message: warning.message, path },
    {
      userId: context.userId ?? undefined,
      ipAddress: context.ipAddress ?? undefined,
      userAgent: context.userAgent ?? undefined,
      sessionId: context.sessionId ?? undefined,
    },
  );
}
