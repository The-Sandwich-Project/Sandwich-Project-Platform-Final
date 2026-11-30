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

/** Last 10 digits, so "+1 (404) 555-0100" and "404-555-0100" match. */
export function normalizePhone(phone: string | null | undefined): string | null {
  const digits = (phone || '').replace(/\D/g, '');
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
