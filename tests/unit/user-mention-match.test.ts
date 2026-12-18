jest.mock('../../server/db', () => ({ db: {} }));
jest.mock('../../server/utils/production-safe-logger', () => ({ logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), log: jest.fn() } }));

import { usersMatchingMentions } from '../../server/utils/user-mention-match';
import { DatabaseStorage } from '../../server/database-storage';

const people = [
  { id: 'u1', isActive: true, firstName: 'Katie', lastName: 'Long', displayName: null, email: 'katie@example.org' },
  { id: 'u2', isActive: true, firstName: 'Jo', lastName: null, displayName: 'Jo B', email: 'jo@example.org' },
  { id: 'u3', isActive: false, firstName: 'Katherine', lastName: 'Old', displayName: null, email: 'old@example.org' },
];
const ids = (terms: string[]) => usersMatchingMentions(people, terms).map((u) => u.id);

describe('usersMatchingMentions (@mentions in comments)', () => {
  it('matches part of a name when the term has 3+ characters, ignoring case', () => {
    expect(ids(['kat'])).toEqual(['u1']);
    expect(ids(['Katie Long'])).toEqual(['u1']);
  });

  it('never matches inactive users', () => {
    expect(ids(['katherine'])).toEqual([]);
  });

  it('short terms must match exactly', () => {
    expect(ids(['jo'])).toEqual(['u2']);
    expect(ids(['ka'])).toEqual([]);
  });

  it('emails only match in full', () => {
    expect(ids(['katie@example.org'])).toEqual(['u1']);
    expect(ids(['example.org'])).toEqual([]);
  });

  it('lists each person once even if several terms match', () => {
    expect(ids(['katie', 'long', 'jo'])).toEqual(['u1', 'u2']);
    expect(ids([])).toEqual([]);
  });
});

it('the database storage can look people up for @mentions (it fell back to an empty memory store before)', () => {
  expect(typeof (DatabaseStorage.prototype as any).getUsersByNameOrEmail).toBe('function');
});
