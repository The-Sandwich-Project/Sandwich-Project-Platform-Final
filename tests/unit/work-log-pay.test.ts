import {
  buildPayRunCsv,
  DEFAULT_PAY_SCHEDULE,
  groupLogsByPerson,
  isDayKey,
  isPayLocked,
  isPeriodEnd,
  logPayStatus,
  parsePaySchedule,
  periodContaining,
  periodEndOnOrAfter,
  periodEndingOn,
  splitMinutes,
  suggestedRunPeriod,
  weekStartKey,
  type PayRunLog,
} from '../../shared/work-log-pay';
import { isWorkLogLocked } from '../../shared/auth-utils';

const S = DEFAULT_PAY_SCHEDULE; // 14-day periods ending Sat Dec 5 2026, payday +1, arrives +1

describe('pay periods', () => {
  it('lines periods up with the anchor, both directions', () => {
    expect(periodEndOnOrAfter('2026-12-05', S)).toBe('2026-12-05');
    expect(periodEndOnOrAfter('2026-12-06', S)).toBe('2026-12-19');
    expect(periodEndOnOrAfter('2026-12-19', S)).toBe('2026-12-19');
    expect(periodEndOnOrAfter('2026-11-22', S)).toBe('2026-12-05');
    expect(periodEndOnOrAfter('2026-11-21', S)).toBe('2026-11-21');
    expect(isPeriodEnd('2026-12-19', S)).toBe(true);
    expect(isPeriodEnd('2026-12-18', S)).toBe(false);
  });

  it('gives TSP dates: Dec 6–19, payday Sun Dec 20, arrives Mon Dec 21, hours due Sat 3pm', () => {
    expect(periodContaining('2026-12-08', S)).toEqual({
      start: '2026-12-06',
      end: '2026-12-19',
      payday: '2026-12-20',
      arrives: '2026-12-21',
      submissionDeadline: { date: '2026-12-19', time: '15:00' },
      approvalDeadline: { date: '2026-12-20', time: '10:00' },
    });
  });

  it('suggests the period whose payday has not passed', () => {
    expect(suggestedRunPeriod('2026-12-08', null, S).end).toBe('2026-12-19');
    // On payday itself, the period that just ended
    expect(suggestedRunPeriod('2026-12-20', null, S).end).toBe('2026-12-19');
    expect(suggestedRunPeriod('2026-12-21', null, S).end).toBe('2027-01-02');
  });

  it('never suggests a period at or before the latest run', () => {
    expect(suggestedRunPeriod('2026-12-20', '2026-12-19', S).end).toBe('2027-01-02');
    // A skipped period isn't resurrected: its hours come along as earlier-period
    expect(suggestedRunPeriod('2027-01-03', '2026-12-05', S).end).toBe('2027-01-02');
  });

  it('follows a changed schedule (weekly, Friday end, payday +2)', () => {
    const weekly = { ...S, periodDays: 7, anchorPeriodEnd: '2026-12-04', paydayOffsetDays: 2 };
    const p = periodContaining('2026-12-08', weekly);
    expect([p.start, p.end, p.payday, p.arrives]).toEqual([
      '2026-12-05',
      '2026-12-11',
      '2026-12-13',
      '2026-12-14',
    ]);
    expect(periodEndingOn('2026-12-11', { ...S, submissionDeadlineOffsetDays: -1 }).submissionDeadline.date).toBe(
      '2026-12-10'
    );
  });

  it('weeks start on Sunday; day keys are validated', () => {
    expect(weekStartKey('2026-12-05')).toBe('2026-11-29'); // Saturday
    expect(weekStartKey('2026-12-06')).toBe('2026-12-06'); // Sunday
    expect(isDayKey('2026-02-30')).toBe(false);
    expect(isDayKey('2026-12-06')).toBe(true);
  });
});

describe('parsePaySchedule', () => {
  it('falls back to the default for missing or bad JSON', () => {
    expect(parsePaySchedule(null)).toEqual(S);
    expect(parsePaySchedule('not json')).toEqual(S);
    expect(parsePaySchedule(JSON.stringify({ periodDays: 2 }))).toEqual(S);
  });
  it('keeps valid overrides and fills in new fields', () => {
    const s = parsePaySchedule(JSON.stringify({ reportRecipients: ['noel@example.org'] }));
    expect(s.reportRecipients).toEqual(['noel@example.org']);
    expect(s.periodDays).toBe(14);
  });
});

describe('statuses and locking', () => {
  it('derives an entry status', () => {
    expect(logPayStatus({ payBatchId: null })).toBe('outstanding');
    expect(logPayStatus({ payBatchId: null, payHoldNote: 'what?' })).toBe('on_hold');
    expect(logPayStatus({ payBatchId: 1, batchStatus: 'draft' })).toBe('in_draft');
    expect(logPayStatus({ payBatchId: 1, batchStatus: 'approved', lineStatus: 'pending' })).toBe('approved');
    expect(logPayStatus({ payBatchId: 1, batchStatus: 'sent', lineStatus: 'pending' })).toBe('sent');
    expect(logPayStatus({ payBatchId: 1, batchStatus: 'sent', lineStatus: 'paid' })).toBe('paid');
    expect(logPayStatus({ payBatchId: 1, batchStatus: 'sent', lineStatus: 'issue' })).toBe('issue');
  });

  it('initiated is its own status, between submitted and paid', () => {
    expect(logPayStatus({ payBatchId: 1, batchStatus: 'sent', lineStatus: 'initiated' })).toBe('initiated');
    expect(logPayStatus({ payBatchId: 1, batchStatus: 'initiated', lineStatus: 'initiated' })).toBe('initiated');
    expect(logPayStatus({ payBatchId: 1, batchStatus: 'initiated', lineStatus: 'paid' })).toBe('paid');
    expect(logPayStatus({ payBatchId: 1, batchStatus: 'initiated', lineStatus: 'issue' })).toBe('issue');
  });

  it('approval does not mean paid', () => {
    expect(logPayStatus({ payBatchId: 1, batchStatus: 'approved' })).not.toBe('paid');
  });

  it('locks entries in approved runs only; unknown run status counts as locked', () => {
    expect(isPayLocked({ payBatchId: null })).toBe(false);
    expect(isPayLocked({ payBatchId: 1, batchStatus: 'draft' })).toBe(false);
    expect(isPayLocked({ payBatchId: 1, batchStatus: 'approved' })).toBe(true);
    expect(isWorkLogLocked({ payBatchId: 1, payBatchStatus: 'draft' })).toBe(false);
    expect(isWorkLogLocked({ payBatchId: 1, payBatchStatus: 'sent' })).toBe(true);
    expect(isWorkLogLocked({ payBatchId: 1 })).toBe(true);
    expect(isWorkLogLocked({ payBatchId: null })).toBe(false);
  });
});

describe('grouping and CSV', () => {
  const log = (over: Partial<PayRunLog>): PayRunLog => ({
    id: 1,
    userId: 'a',
    description: 'work',
    minutes: 60,
    workDate: '2026-12-08',
    createdAt: null,
    payBatchId: null,
    payHoldNote: null,
    enteredByName: null,
    ...over,
  });

  it('keeps backdated entries in date order, not a separate section', () => {
    const people = groupLogsByPerson(
      [
        log({ id: 1, workDate: '2026-12-08' }),
        log({ id: 2, workDate: '2026-12-02' }), // earlier period, entered later
        log({ id: 3, workDate: '2026-12-15' }),
      ],
      new Map([['a', { name: 'Ann', email: null }]])
    );
    expect(people[0].logs.map((l) => l.workDate)).toEqual(['2026-12-15', '2026-12-08', '2026-12-02']);
  });

  it('splits period and earlier-period minutes', () => {
    expect(
      splitMinutes([log({ workDate: '2026-12-02', minutes: 90 }), log({ minutes: 30 })], '2026-12-06')
    ).toEqual({ period: 30, backlog: 90, total: 120 });
  });

  it('writes a spreadsheet-safe CSV with per-person totals', () => {
    const people = groupLogsByPerson(
      [log({ description: '=HYPERLINK("x"), "quoted"' }), log({ id: 2, workDate: '2026-12-02', minutes: 45 })],
      new Map([['a', { name: 'Ann', email: 'ann@example.org' }]])
    );
    const csv = buildPayRunCsv(people, '2026-12-06');
    expect(csv).toContain(`"'=HYPERLINK(""x""), ""quoted"""`);
    expect(csv).toContain('Ann,ann@example.org,2026-12-02,0.75,yes,work');
    expect(csv).toContain('Ann,ann@example.org,1.00,0.75,1.75,');
  });
});

describe('payroll email', () => {
  const { buildPayRunEmail } = require('../../server/services/work-log-pay-email');
  const run = {
    id: 7,
    periodStart: '2026-11-22',
    periodEnd: '2026-12-05',
    payday: '2026-12-06',
    note: null,
    approvedByName: 'Christine',
    approvedAt: null,
  };
  const person = (userId: string, name: string) => ({
    userId,
    name,
    email: null,
    logs: [
      { id: 1, userId, description: 'Work', minutes: 90, workDate: '2026-11-23', createdAt: null, payBatchId: 7, payHoldNote: null, enteredByName: null },
    ],
  });

  it("names the person in a one-person payroll's subject and heading", () => {
    const email = buildPayRunEmail({ run, arrives: '2026-12-07', people: [person('u1', 'Casey One')] });
    expect(email.subject).toMatch(/^Hours to pay Casey One: /);
    expect(email.subject).toContain('[#7]');
    expect(email.html).toContain('Hours to pay Casey One');
    expect(email.text).toContain('Hours to pay Casey One');
  });

  it('keeps a neutral title for an older everyone run', () => {
    const email = buildPayRunEmail({
      run,
      arrives: '2026-12-07',
      people: [person('u1', 'Casey One'), person('u2', 'Corey Two')],
    });
    expect(email.subject).toMatch(/^Hours to pay: /);
  });
});
