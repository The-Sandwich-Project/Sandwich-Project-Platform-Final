/**
 * Which users an @mention in a comment refers to. Shared by the database and
 * in-memory storage so they match people the same way.
 *
 * - Only active users can be mentioned (don't reveal inactive accounts).
 * - A term of 3+ characters matches part of a full name or display name.
 * - A shorter term must equal the full name, display name or email.
 * - An email only ever matches exactly (no guessing addresses by fragment).
 */
type MentionableUser = {
  isActive?: boolean | null;
  firstName?: string | null;
  lastName?: string | null;
  displayName?: string | null;
  email?: string | null;
};

export function usersMatchingMentions<T extends MentionableUser>(candidates: T[], searchTerms: string[]): T[] {
  if (!searchTerms || searchTerms.length === 0) return [];
  const terms = searchTerms.map((term) => term.toLowerCase().trim()).filter(Boolean);

  return candidates.filter((user) => {
    if (!user.isActive) return false;
    const fullName = (user.firstName && user.lastName
      ? `${user.firstName} ${user.lastName}`
      : user.firstName || ''
    ).toLowerCase();
    const email = (user.email || '').toLowerCase();
    const displayName = (user.displayName || '').toLowerCase();

    return terms.some((term) =>
      term.length < 3
        ? fullName === term || email === term || displayName === term
        : fullName.includes(term) || displayName.includes(term) || email === term
    );
  });
}
