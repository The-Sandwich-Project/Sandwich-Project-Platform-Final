/**
 * "Save anyway" for status rules, shared by server and client.
 *
 * The server checks status rules (a reason for declined / cancelled /
 * non_event, a date for scheduled). Staff may override them: a request that
 * breaks one gets a 400 whose body has `canOverride: true`. The client asks
 * the user to confirm, then resends the same request with
 * STATUS_OVERRIDE_FLAG: true. The server saves it and writes an audit_logs
 * row (action STATUS_RULE_OVERRIDE).
 */
export const STATUS_OVERRIDE_FLAG = 'acknowledgeStatusWarnings';

/** True when a failed request's response body offers a "Save anyway". */
export function offersStatusOverride(status: number | undefined, data: unknown): boolean {
  return status === 400 && !!data && typeof data === 'object' && (data as { canOverride?: unknown }).canOverride === true;
}

/** The question shown to the user, built from the server's rule message. */
export function statusOverridePrompt(data: unknown): string {
  const message =
    data && typeof data === 'object' && typeof (data as { message?: unknown }).message === 'string'
      ? (data as { message: string }).message
      : 'This change breaks a status rule.';
  return `${message}\n\nSave anyway? The override will be recorded.`;
}

/** The request body to resend after the user confirms. */
export function withStatusOverride<T extends Record<string, unknown>>(body: T): T & { [STATUS_OVERRIDE_FLAG]: true } {
  return { ...body, [STATUS_OVERRIDE_FLAG]: true } as T & { [STATUS_OVERRIDE_FLAG]: true };
}
