/**
 * Remove the pending SMS verification code from a user before it is sent to
 * an admin. The admin "Confirm by text code" flow in Manage SMS only proves
 * consent if the recipient reads the code back; if the code were in the
 * users list, the admin could confirm without them.
 */
export function redactSmsVerificationCode<T>(user: T): T {
  const u = user as any;
  const smsConsent = u?.metadata?.smsConsent;
  if (!smsConsent || !('verificationCode' in smsConsent)) return user;
  const { verificationCode: _omit, ...rest } = smsConsent;
  return { ...u, metadata: { ...u.metadata, smsConsent: rest } } as T;
}
