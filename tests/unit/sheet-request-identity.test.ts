import {
  isSameSubmission,
  rowNumberMatchIsSameRequest,
  SAME_SUBMISSION_WINDOW_MS,
} from '../../server/utils/sheet-request-identity';
import { normalizePreviouslyHosted, PREVIOUSLY_HOSTED_LABELS } from '../../shared/previously-hosted';

const submitted = new Date('2025-11-20T17:13:30Z');
const stored = {
  organizationName: 'Oak Hill School',
  email: 'pat@oakhill.org',
  createdAt: submitted,
  externalId: 'auto-c3JhamE',
};
const incoming = {
  organizationName: '  oak hill school ',
  email: 'PAT@oakhill.org',
  submittedAt: submitted,
  externalIds: ['auto-b287cd0aaaaaaaaa', 'auto-c3JhamE', 'auto-b287cd0aaaaaaaaa'],
};
const later = (ms: number) => new Date(submitted.getTime() + ms);

describe('isSameSubmission', () => {
  it('matches the same organization, email and submission time, ignoring case and spaces', () => {
    expect(isSameSubmission(stored, incoming)).toBe(true);
  });

  it('allows the 4-5 hour shift from old timezone parsing, but not more than the window', () => {
    expect(isSameSubmission(stored, { ...incoming, submittedAt: later(5 * 3600 * 1000) })).toBe(true);
    expect(isSameSubmission(stored, { ...incoming, submittedAt: later(SAME_SUBMISSION_WINDOW_MS + 1000) })).toBe(false);
    expect(isSameSubmission(stored, { ...incoming, submittedAt: later(24 * 3600 * 1000) })).toBe(false);
  });

  it('never matches on missing values', () => {
    expect(isSameSubmission({ ...stored, email: null }, { ...incoming, email: null })).toBe(false);
    expect(isSameSubmission({ ...stored, organizationName: '' }, { ...incoming, organizationName: '' })).toBe(false);
    expect(isSameSubmission(stored, { ...incoming, submittedAt: null })).toBe(false);
    expect(isSameSubmission({ ...stored, createdAt: null }, incoming)).toBe(false);
  });

  it('a different email or organization is a different request', () => {
    expect(isSameSubmission(stored, { ...incoming, email: 'office@oakhill.org' })).toBe(false);
    expect(isSameSubmission(stored, { ...incoming, organizationName: 'Oak Hill PTA' })).toBe(false);
  });

  it('different messages are different requests; a missing message on either side does not decide', () => {
    expect(isSameSubmission({ ...stored, message: 'Spring drive' }, { ...incoming, message: 'Fall drive' })).toBe(false);
    expect(isSameSubmission({ ...stored, message: 'Spring  Drive ' }, { ...incoming, message: 'spring drive' })).toBe(true);
    expect(isSameSubmission({ ...stored, message: null }, { ...incoming, message: 'Fall drive' })).toBe(true);
  });

  it('reads a stored time given as a string', () => {
    expect(isSameSubmission({ ...stored, createdAt: '2025-11-20T17:13:30.000Z' }, incoming)).toBe(true);
  });
});

describe('rowNumberMatchIsSameRequest', () => {
  const unrelatedIds = { ...incoming, externalIds: ['auto-zzzz'] };

  it('different organizations are different requests', () => {
    expect(rowNumberMatchIsSameRequest(stored, { ...incoming, organizationName: 'Maple PTA' })).toBe(false);
  });

  it('a stored id this row could have is the same request', () => {
    expect(rowNumberMatchIsSameRequest({ ...stored, createdAt: later(90 * 86400000) }, incoming)).toBe(true);
  });

  it('same organization submitting at another time is a new request (returning group)', () => {
    expect(rowNumberMatchIsSameRequest(stored, { ...unrelatedIds, submittedAt: later(100 * 86400000) })).toBe(false);
  });

  it('same organization and submission time is the same request even if the email was edited', () => {
    expect(rowNumberMatchIsSameRequest(stored, { ...unrelatedIds, email: 'new@oakhill.org' })).toBe(true);
  });

  it('keeps the old answer when there is no submission time to compare', () => {
    expect(rowNumberMatchIsSameRequest(stored, { ...unrelatedIds, submittedAt: null })).toBe(true);
    expect(rowNumberMatchIsSameRequest({ ...stored, organizationName: null, createdAt: null }, unrelatedIds)).toBe(true);
  });
});

describe('normalizePreviouslyHosted (the form\'s Yes / No / Not Sure)', () => {
  it.each([
    ['Yes', 'yes'], ['yes', 'yes'], [' YES ', 'yes'],
    ['No', 'no'], ['no', 'no'],
    ["I'm not sure", 'i_dont_know'], ['Not Sure', 'i_dont_know'], ['i_dont_know', 'i_dont_know'],
    ['', 'i_dont_know'], [null, 'i_dont_know'], [undefined, 'i_dont_know'],
  ])('%p -> %p', (input, expected) => {
    expect(normalizePreviouslyHosted(input)).toBe(expected);
  });

  it('labels every answer, and "not sure" is not shown as first time', () => {
    expect(PREVIOUSLY_HOSTED_LABELS[normalizePreviouslyHosted('Yes')]).toBe('Yes');
    expect(PREVIOUSLY_HOSTED_LABELS[normalizePreviouslyHosted("I'm not sure")]).toBe('Not Sure');
  });
});
