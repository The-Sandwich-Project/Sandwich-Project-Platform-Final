import { isReminderContact, normalizePhone } from '../utils/reminder-recipients';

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

  it('rejects short or empty numbers', () => {
    expect(normalizePhone('555-0100')).toBeNull();
    expect(normalizePhone(null)).toBeNull();
  });
});
