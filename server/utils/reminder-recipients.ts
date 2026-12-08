/**
 * Matching app users to a host location's reminder contacts.
 *
 * Weekly collection reminder texts go only to the people a location's
 * reminder is for (see getReminderContacts in server/weekly-monitoring.ts),
 * and only if they've opted in to texts. Host contacts aren't linked to user
 * accounts, so a user counts as that contact when their account email or
 * their opted-in phone number matches the contact's.
 */

export interface ContactIdentity {
  email: string | null;
  phone: string | null;
}

export interface UserIdentity {
  email: string | null | undefined;
  smsPhone: string | null | undefined;
}

/**
 * Last 10 digits, so "+1 (404) 555-0100" and "404-555-0100" match. An
 * extension ("x123", "ext. 123") is dropped first, so its digits aren't
 * mistaken for the end of the number.
 */
export function normalizePhone(phone: string | null | undefined): string | null {
  const withoutExtension = (phone || '').replace(/\s*(?:x|ext\.?|extension)\s*\d+\s*$/i, '');
  const digits = withoutExtension.replace(/\D/g, '');
  return digits.length >= 10 ? digits.slice(-10) : null;
}

function normalizeEmail(email: string | null | undefined): string | null {
  const e = (email || '').trim().toLowerCase();
  return e || null;
}

/** Whether this user is one of the location's reminder contacts. */
export function isReminderContact(
  user: UserIdentity,
  contacts: ContactIdentity[]
): boolean {
  const userEmail = normalizeEmail(user.email);
  const userPhone = normalizePhone(user.smsPhone);
  return contacts.some((c) => {
    const contactEmail = normalizeEmail(c.email);
    const contactPhone = normalizePhone(c.phone);
    return (
      (!!userEmail && userEmail === contactEmail) ||
      (!!userPhone && userPhone === contactPhone)
    );
  });
}

export interface SmsConsentLike {
  status?: string;
  enabled?: boolean;
  phoneNumber?: string;
  /** Legacy single value, kept in sync with campaignTypes[0] */
  campaignType?: string;
  /** Every campaign the user is on ('hosts', 'events') */
  campaignTypes?: string[];
}

export interface ReminderCandidate {
  email: string | null | undefined;
  isActive?: boolean | null;
  smsConsent?: SmsConsentLike | null;
}

/**
 * Why this user can't get collection reminder texts at all, whatever
 * location they're a contact for, or null if they can. The admin screen
 * shows these reasons; selectReminderRecipients uses the same check.
 */
export function reminderTextBlocker(user: ReminderCandidate): string | null {
  if (user.isActive === false) return 'Inactive user';
  const consent = user.smsConsent;
  if (!consent?.phoneNumber || !consent.enabled) return 'Not signed up for texts';
  if (consent.status !== 'confirmed') return 'Text sign-up not confirmed';
  // campaignTypes is the real list; a user on ['events', 'hosts'] has
  // campaignType 'events', so the legacy field alone isn't enough.
  const hostsCampaign = Array.isArray(consent.campaignTypes)
    ? consent.campaignTypes.includes('hosts')
    : !consent.campaignType || consent.campaignType === 'hosts';
  if (!hostsCampaign) return 'Not signed up for Collection Reminders texts';
  return null;
}

/**
 * The users a location's collection reminder text goes to: active users who
 * are one of the location's reminder contacts AND have confirmed SMS opt-in
 * for collection reminders ('hosts' campaign, or opted in before campaign
 * types existed). Everyone else is left out, however they opted in.
 */
export function selectReminderRecipients<T extends ReminderCandidate>(
  users: T[],
  contacts: ContactIdentity[]
): T[] {
  return users.filter(
    (user) =>
      reminderTextBlocker(user) === null &&
      isReminderContact({ email: user.email, smsPhone: user.smsConsent?.phoneNumber }, contacts)
  );
}
