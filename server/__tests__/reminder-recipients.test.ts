import {
  isReminderContact,
  normalizePhone,
  reminderTextBlocker,
  selectReminderRecipients,
} from '../utils/reminder-recipients';

const jen = { email: 'jenmcohen@gmail.com', phone: '(404) 555-0100' };

describe('isReminderContact', () => {
  it("matches the location's contact by email, ignoring case", () => {
    expect(isReminderContact({ email: 'JenMCohen@gmail.com', smsPhone: null }, [jen])).toBe(true);
  });

  it('matches by opted-in phone when the account email differs', () => {
    expect(
      isReminderContact({ email: 'jen@work.example', smsPhone: '+14045550100' }, [jen])
    ).toBe(true);
  });

  it("does not match someone who isn't the location's contact", () => {
    expect(
      isReminderContact({ email: 'someone@example.com', smsPhone: '+16785550199' }, [jen])
    ).toBe(false);
  });

  it('does not match on missing values', () => {
    expect(isReminderContact({ email: null, smsPhone: null }, [{ email: null, phone: null }])).toBe(
      false
    );
    expect(isReminderContact({ email: '', smsPhone: '' }, [{ email: '', phone: '' }])).toBe(false);
  });

  it('matches any of several contacts (Dunwoody)', () => {
    const contacts = [
      { email: 'a@example.com', phone: null },
      { email: 'b@example.com', phone: null },
    ];
    expect(isReminderContact({ email: 'b@example.com', smsPhone: null }, contacts)).toBe(true);
  });
});

describe('normalizePhone', () => {
  it('keeps the last 10 digits', () => {
    expect(normalizePhone('+1 (404) 555-0100')).toBe('4045550100');
    expect(normalizePhone('404.555.0100')).toBe('4045550100');
  });

  it('drops an extension instead of treating it as the end of the number', () => {
    expect(normalizePhone('(404) 555-0100 x123')).toBe('4045550100');
    expect(normalizePhone('404-555-0100 ext. 45')).toBe('4045550100');
  });

  it('rejects short or empty numbers', () => {
    expect(normalizePhone('555-0100')).toBeNull();
    expect(normalizePhone(null)).toBeNull();
  });
});

describe('selectReminderRecipients', () => {
  const optedIn = (phoneNumber: string, campaignType?: string) => ({
    status: 'confirmed',
    enabled: true,
    phoneNumber,
    campaignType,
  });

  // The Nov 2026 incident: every opted-in user got every location's reminder.
  const users = [
    { name: 'jen', email: 'jenmcohen@gmail.com', isActive: true, smsConsent: optedIn('+14045550100', 'hosts') },
    { name: 'intake', email: 'intake@example.com', isActive: true, smsConsent: optedIn('+16785550101', 'hosts') },
    { name: 'legacy', email: 'old@example.com', isActive: true, smsConsent: optedIn('+16785550102') },
    { name: 'inactive', email: 'gone@example.com', isActive: false, smsConsent: optedIn('+16785550103') },
  ];

  it("texts only the location's contact, not every opted-in user", () => {
    const picked = selectReminderRecipients(users, [jen]);
    expect(picked.map((u) => u.name)).toEqual(['jen']);
  });

  it('texts no one when no opted-in user is the contact', () => {
    expect(
      selectReminderRecipients(users, [{ email: 'nobody@example.com', phone: null }])
    ).toEqual([]);
  });

  it("skips the contact if they haven't confirmed SMS opt-in", () => {
    const pending = [{ ...users[0], smsConsent: { ...users[0].smsConsent, status: 'pending' } }];
    expect(selectReminderRecipients(pending, [jen])).toEqual([]);
    const disabled = [{ ...users[0], smsConsent: { ...users[0].smsConsent, enabled: false } }];
    expect(selectReminderRecipients(disabled, [jen])).toEqual([]);
  });

  it('skips the contact if they only opted in to event texts', () => {
    const eventsOnly = [{ ...users[0], smsConsent: optedIn('+14045550100', 'events') }];
    expect(selectReminderRecipients(eventsOnly, [jen])).toEqual([]);
  });

  it('includes a contact on both campaigns even when events is listed first', () => {
    const both = [
      { ...users[0], smsConsent: { ...optedIn('+14045550100', 'events'), campaignTypes: ['events', 'hosts'] } },
    ];
    expect(selectReminderRecipients(both, [jen]).length).toBe(1);
  });

  it('skips a contact whose campaign list leaves out collection reminders', () => {
    const eventsList = [
      { ...users[0], smsConsent: { ...optedIn('+14045550100'), campaignTypes: ['events'] } },
    ];
    expect(selectReminderRecipients(eventsList, [jen])).toEqual([]);
  });

  it('skips an inactive user even when they are the contact', () => {
    expect(
      selectReminderRecipients(users, [{ email: 'gone@example.com', phone: null }])
    ).toEqual([]);
  });
});

describe('reminderTextBlocker', () => {
  const consent = { status: 'confirmed', enabled: true, phoneNumber: '+14045550100' };

  it('allows an active, confirmed collection-reminder sign-up', () => {
    expect(reminderTextBlocker({ email: 'a@example.com', isActive: true, smsConsent: consent })).toBeNull();
  });

  it('explains each reason someone would not get a text', () => {
    expect(reminderTextBlocker({ email: 'a', isActive: false, smsConsent: consent })).toBe('Inactive user');
    expect(reminderTextBlocker({ email: 'a', smsConsent: null })).toBe('Not signed up for texts');
    expect(
      reminderTextBlocker({ email: 'a', smsConsent: { ...consent, status: 'pending_confirmation' } })
    ).toBe('Text sign-up not confirmed');
    expect(
      reminderTextBlocker({ email: 'a', smsConsent: { ...consent, campaignTypes: ['events'] } })
    ).toBe('Not signed up for Collection Reminders texts');
  });
});
