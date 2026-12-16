/**
 * The email that sends approved payroll hours to whoever sends payments: a
 * per-person summary of hours (period hours, earlier-period hours, total),
 * each person's entries in date order with earlier-period ones marked, and
 * the same data as a CSV attachment. Hours only; no pay amounts.
 */
import {
  buildPayRunCsv,
  decimalHours,
  formatMinutesAsHours,
  splitMinutes,
  type PayRunPerson,
} from '@shared/work-log-pay';

export interface PayRunEmailInput {
  run: {
    id: number;
    periodStart: string;
    periodEnd: string;
    payday: string;
    note: string | null;
    approvedByName: string | null;
    approvedAt: Date | string | null;
  };
  arrives: string;
  paymentRecorded: boolean;
  payments: { userId: string; status: string; paidOn: string | null }[];
  people: PayRunPerson[];
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** '2026-12-20' -> 'Sun, Dec 20, 2026' (day keys, formatted in UTC so they never shift). */
export function formatDayKey(key: string, withWeekday = false): string {
  return new Date(`${key}T00:00:00Z`).toLocaleDateString('en-US', {
    timeZone: 'UTC',
    ...(withWeekday ? { weekday: 'short' as const } : {}),
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

export function buildPayRunEmail(input: PayRunEmailInput) {
  const { run, people, payments } = input;
  const allPaid = payments.length > 0 && payments.every((payment) => payment.status === 'paid');
  const referenceOnly = input.paymentRecorded || payments.some((payment) => payment.status !== 'pending');
  const paymentByPerson = new Map(payments.map((payment) => [payment.userId, payment]));
  const paymentSummary = (userId: string) => {
    const payment = paymentByPerson.get(userId);
    const label = { paid: 'Marked paid', initiated: 'Payment initiated', issue: 'Payment issue' }[
      payment?.status as 'paid' | 'initiated' | 'issue'
    ] ?? 'Payment pending';
    return payment?.paidOn ? `${label} · recorded paid date ${formatDayKey(payment.paidOn, true)}` : label;
  };
  const period = `${formatDayKey(run.periodStart)} – ${formatDayKey(run.periodEnd)}`;
  const totals = people.reduce(
    (acc, p) => {
      const m = splitMinutes(p.logs, run.periodStart);
      acc.period += m.period;
      acc.backlog += m.backlog;
      return acc;
    },
    { period: 0, backlog: 0 }
  );
  const total = totals.period + totals.backlog;
  // Payroll is approved one person at a time, so the title names them.
  const who = people.length === 1 ? people[0].name : null;
  const reportTitle = allPaid ? 'Paid hours' : referenceOnly ? 'Payroll status' : 'Hours to pay';
  const title = who ? `${reportTitle}${referenceOnly ? ' for' : ''} ${who}: ${period}` : `${reportTitle}: ${period}`;
  const subject = referenceOnly ? `${title} [#${run.id}]` : `${title} (payday ${formatDayKey(run.payday, true)}) [#${run.id}]`;
  const statusLine = referenceOnly
    ? 'For your records. Check the Payroll tab for any payment corrections.'
    : `Payday ${formatDayKey(run.payday, true)} · arrives ${formatDayKey(input.arrives, true)}`;
  const csvMessage = referenceOnly
    ? 'A printable timesheet PDF and an hours-only CSV are attached for your records.'
    : "A printable timesheet PDF and a CSV are attached. Once payments go out, mark the run paid on the Work Log page’s Payroll tab (or reply with the payment date).";

  const cell = 'padding:6px 10px;border-bottom:1px solid #e5e7eb;font-size:14px;';
  const head = `${cell}text-align:left;background:#f3f4f6;font-weight:600;`;
  const num = `${cell}text-align:right;font-variant-numeric:tabular-nums;`;

  const summaryRows = people
    .map((p) => {
      const m = splitMinutes(p.logs, run.periodStart);
      return `<tr>
        <td style="${cell}">${escapeHtml(p.name)}${referenceOnly ? `<br>${escapeHtml(paymentSummary(p.userId))}` : ''}</td>
        <td style="${num}">${decimalHours(m.period)}</td>
        <td style="${num}">${m.backlog ? decimalHours(m.backlog) : '–'}</td>
        <td style="${num}font-weight:600;">${decimalHours(m.total)}</td>
      </tr>`;
    })
    .join('');

  const details = people
    .map((p) => {
      const m = splitMinutes(p.logs, run.periodStart);
      const rows = [...p.logs]
        .reverse()
        .map((l) => {
          const earlier = l.workDate < run.periodStart;
          return `<tr>
            <td style="${cell}white-space:nowrap;">${formatDayKey(l.workDate)}${
              earlier ? ' <strong style="color:#92400e;">(earlier period)</strong>' : ''
            }</td>
            <td style="${num}">${formatMinutesAsHours(l.minutes)}</td>
            <td style="${cell}">${escapeHtml(l.description)}</td>
          </tr>`;
        })
        .join('');
      return `<h3 style="margin:24px 0 4px;font-size:16px;">${escapeHtml(p.name)}: ${decimalHours(m.total)} hours</h3>
        <table style="border-collapse:collapse;width:100%;">${rows}</table>`;
    })
    .join('');

  const approved = run.approvedAt
    ? new Date(run.approvedAt).toLocaleString('en-US', {
        timeZone: 'America/New_York',
        dateStyle: 'medium',
        timeStyle: 'short',
      })
    : null;

  const html = `<div style="font-family:Arial,sans-serif;color:#111827;max-width:720px;">
    <h2 style="font-size:20px;margin:0 0 8px;">${escapeHtml(title)}</h2>
    <p style="font-size:14px;margin:0 0 4px;">${escapeHtml(statusLine)}</p>
    <p style="font-size:14px;margin:0 0 4px;">Approved${run.approvedByName ? ` by ${escapeHtml(run.approvedByName)}` : ''}${approved ? ` on ${approved}` : ''}.</p>
    <p style="font-size:14px;margin:0 0 16px;">${people.length} ${people.length === 1 ? 'person' : 'people'} · <strong>${decimalHours(total)} hours</strong> total. "Earlier period" hours were worked before ${formatDayKey(run.periodStart)}.</p>
    ${run.note ? `<p style="font-size:14px;"><strong>Note:</strong> ${escapeHtml(run.note)}</p>` : ''}
    <table style="border-collapse:collapse;width:100%;">
      <tr><th style="${head}">Person</th><th style="${head}text-align:right;">Period hours</th><th style="${head}text-align:right;">Earlier-period hours</th><th style="${head}text-align:right;">Total hours</th></tr>
      ${summaryRows}
      <tr><td style="${cell}font-weight:600;">Total</td><td style="${num}">${decimalHours(totals.period)}</td><td style="${num}">${decimalHours(totals.backlog)}</td><td style="${num}font-weight:600;">${decimalHours(total)}</td></tr>
    </table>
    <p style="font-size:14px;">${escapeHtml(csvMessage)}</p>
    ${details}
  </div>`;

  const text = [
    title,
    statusLine,
    run.approvedByName ? `Approved by ${run.approvedByName}${approved ? ` on ${approved}` : ''}.` : '',
    run.note ? `Note: ${run.note}` : '',
    '',
    ...people.map((p) => {
      const m = splitMinutes(p.logs, run.periodStart);
      return `${p.name}: ${decimalHours(m.total)} hours (${decimalHours(m.period)} this period${
        m.backlog ? `, ${decimalHours(m.backlog)} earlier period` : ''
      })${referenceOnly ? ` · ${paymentSummary(p.userId)}` : ''}`;
    }),
    '',
    `Total: ${decimalHours(total)} hours`,
    '',
    csvMessage,
  ]
    .filter((line, i, all) => line !== '' || all[i - 1] !== '')
    .join('\n');

  return {
    subject,
    html,
    text,
    csv: buildPayRunCsv(people, run.periodStart),
    csvFilename: `pay-run-${run.id}-${run.periodStart}-to-${run.periodEnd}.csv`,
  };
}
