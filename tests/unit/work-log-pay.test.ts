import {
  buildPayRunCsv,
  DEFAULT_PAY_SCHEDULE,
  duePeriodEnd,
  groupLogsByPerson,
  isDayKey,
  isPayLocked,
  isPeriodEnd,
  logPayStatus,
  periodContaining,
  periodEndOnOrAfter,
  splitMinutes,
  suggestedRunPeriod,
  weekStartKey,
  type PayRunLog,
} from '../../shared/work-log-pay';
import { isWorkLogLocked } from '../../shared/auth-utils';

const S = DEFAULT_PAY_SCHEDULE;

describe('pay periods', () => {
  it('puts Friday and Saturday in different biweekly periods', () => {
    expect(periodEndOnOrAfter('2026-12-04', S)).toBe('2026-12-04');
    expect(periodEndOnOrAfter('2026-12-05', S)).toBe('2026-12-18');
    expect(periodEndOnOrAfter('2026-11-20', S)).toBe('2026-11-20');
    expect(isPeriodEnd('2026-12-18', S)).toBe(true);
    expect(isPeriodEnd('2026-12-19', S)).toBe(false);
  });

  it('keeps the existing payout cadence while ending the period Friday', () => {
    expect(periodContaining('2026-12-08', S)).toEqual({
      start: '2026-12-05',
      end: '2026-12-18',
      payday: '2026-12-20',
      arrives: '2026-12-21',
    });
  });

  it('offers the period that just ended over the submission weekend', () => {
    expect(suggestedRunPeriod('2026-12-19', null, S).end).toBe('2026-12-18');
    expect(suggestedRunPeriod('2026-12-20', null, S).end).toBe('2026-12-18');
    expect(suggestedRunPeriod('2026-12-21', null, S).end).toBe('2027-01-01');
  });

  it('suggests a later run after finalization so late entries can carry forward', () => {
    expect(suggestedRunPeriod('2026-12-20', '2026-12-18', S).end).toBe('2027-01-01');
    expect(suggestedRunPeriod('2027-01-03', '2026-12-04', S).end).toBe('2027-01-01');
  });

  it('groups Saturday through Friday into the same week', () => {
    expect(weekStartKey('2026-12-04')).toBe('2026-11-28');
    expect(weekStartKey('2026-12-05')).toBe('2026-12-05');
    expect(weekStartKey('2026-12-11')).toBe('2026-12-05');
    expect(isDayKey('2026-02-30')).toBe(false);
    expect(isDayKey('2026-12-06')).toBe(true);
  });
});

describe('statuses and locking', () => {
  it('derives an entry status', () => {
    expect(logPayStatus({ payBatchId: null })).toBe('outstanding');
    expect(logPayStatus({ payBatchId: 1, batchStatus: 'draft' })).toBe('in_draft');
    expect(logPayStatus({ payBatchId: 1, batchStatus: 'approved', lineStatus: 'pending' })).toBe('approved');
    expect(logPayStatus({ payBatchId: 1, batchStatus: 'sent', lineStatus: 'pending' })).toBe('sent');
    expect(logPayStatus({ payBatchId: 1, batchStatus: 'sent', lineStatus: 'paid' })).toBe('paid');
    expect(logPayStatus({ payBatchId: 1, batchStatus: 'sent', lineStatus: 'issue' })).toBe('issue');
  });

  it('marks unassigned hours outstanding only once their scheduled payday arrives', () => {
    const workDate = '2026-12-08';
    const beforePayday = { workDate, dueThrough: duePeriodEnd('2026-12-19') };
    expect(duePeriodEnd('2026-12-06')).toBe('2026-12-04');
    expect(duePeriodEnd('2026-12-19')).toBe('2026-12-04');
    expect(duePeriodEnd('2026-12-20')).toBe('2026-12-18');
    expect(duePeriodEnd('2026-12-21')).toBe('2026-12-18');
    expect(logPayStatus({ payBatchId: null }, beforePayday)).toBe('not_due');
    expect(logPayStatus({ payBatchId: null }, { workDate, dueThrough: duePeriodEnd('2026-12-20') })).toBe('outstanding');
    expect(logPayStatus({ payBatchId: null, excludedFromPayroll: true }, beforePayday)).toBe('excluded');
    expect(logPayStatus({ payBatchId: 1, lineStatus: 'paid' }, beforePayday)).toBe('paid');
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
  const pending = { paymentRecorded: false, payments: [] };
  const person = (userId: string, name: string) => ({
    userId,
    name,
    email: null,
    logs: [
      { id: 1, userId, description: 'Work', minutes: 90, workDate: '2026-11-23', createdAt: null, payBatchId: 7, enteredByName: null },
    ],
  });

  it("names the person in a one-person payroll's subject and heading", () => {
    const email = buildPayRunEmail({ ...pending, run, arrives: '2026-12-07', people: [person('u1', 'Casey One')] });
    expect(email.subject).toMatch(/^Hours to pay Casey One: /);
    expect(email.subject).toContain('[#7]');
    expect(email.html).toContain('Hours to pay Casey One');
    expect(email.text).toContain('Hours to pay Casey One');
  });

  it('keeps a neutral title for an older everyone run', () => {
    const email = buildPayRunEmail({
      ...pending,
      run,
      arrives: '2026-12-07',
      people: [person('u1', 'Casey One'), person('u2', 'Corey Two')],
    });
    expect(email.subject).toMatch(/^Hours to pay: /);
  });
  it('sends finalized payroll as a paid record with the recorded date', () => {
    const email = buildPayRunEmail({
      run,
      arrives: '2026-12-07',
      people: [person('u1', 'Casey One')],
      paymentRecorded: true,
      payments: [{ userId: 'u1', status: 'paid', paidOn: '2026-12-09' }],
    });
    expect(email.subject).toMatch(/^Paid hours for Casey One: /);
    for (const body of [email.html, email.text]) {
      expect(body).toContain('Dec 9, 2026');
      expect(body).not.toMatch(/Hours to pay|Once payments go out/i);
    }
  });

  it('keeps a corrected payment report informational after a reset', () => {
    const email = buildPayRunEmail({
      run,
      arrives: '2026-12-07',
      people: [person('u1', 'Casey One')],
      paymentRecorded: true,
      payments: [{ userId: 'u1', status: 'pending', paidOn: null }],
    });
    expect(email.subject).toMatch(/^Payroll status/);
    expect(email.text).toContain('Payment pending');
    expect(email.text).not.toContain('Once payments go out');
  });
});
