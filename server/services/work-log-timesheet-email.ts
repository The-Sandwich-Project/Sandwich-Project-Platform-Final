/**
 * The email that sends an approved timesheet to whoever cuts the checks:
 * a per-person summary, each person's weekly breakdown with entries, and the
 * same data as a CSV attachment for a spreadsheet.
 */
import {
  buildTimesheetCsv,
  decimalHours,
  formatMinutesAsHours,
  type TimesheetPerson,
} from '@shared/work-log-timesheets';

export interface TimesheetEmailInput {
  periodStart: string;
  periodEnd: string;
  paidOn: string;
  note: string | null;
  approvedByName: string | null;
  people: TimesheetPerson[];
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** '2026-12-06' -> 'Dec 6, 2026' (day keys, formatted in UTC so they never shift). */
export function formatDayKey(key: string): string {
  return new Date(`${key}T00:00:00Z`).toLocaleDateString('en-US', {
    timeZone: 'UTC',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

function weekRange(weekStart: string): string {
  const end = new Date(`${weekStart}T00:00:00Z`);
  end.setUTCDate(end.getUTCDate() + 6);
  return `${formatDayKey(weekStart)} – ${formatDayKey(end.toISOString().slice(0, 10))}`;
}

export function buildTimesheetEmail(input: TimesheetEmailInput): {
  subject: string;
  html: string;
  text: string;
  csv: string;
  csvFilename: string;
} {
  const period = `${formatDayKey(input.periodStart)} – ${formatDayKey(input.periodEnd)}`;
  const totalMinutes = input.people.reduce((sum, p) => sum + p.minutes, 0);
  const subject = `Timesheet for ${period} (paid ${formatDayKey(input.paidOn)})`;

  const cell = 'padding:6px 10px;border-bottom:1px solid #e5e7eb;font-size:14px;';
  const head = `${cell}text-align:left;background:#f3f4f6;font-weight:600;`;
  const num = `${cell}text-align:right;font-variant-numeric:tabular-nums;`;

  const summaryRows = input.people
    .map(
      (p) => `<tr>
        <td style="${cell}">${escapeHtml(p.name)}</td>
        <td style="${cell}">${escapeHtml(p.email ?? '')}</td>
        <td style="${num}">${formatMinutesAsHours(p.minutes)}</td>
        <td style="${num}">${decimalHours(p.minutes)}</td>
      </tr>`
    )
    .join('');

  const details = input.people
    .map((p) => {
      const weeks = p.weeks
        .map((w) => {
          const entries = w.logs
            .map(
              (l) => `<tr>
                <td style="${cell}white-space:nowrap;">${formatDayKey(l.workDate)}</td>
                <td style="${num}">${formatMinutesAsHours(l.minutes)}</td>
                <td style="${cell}">${escapeHtml(l.description)}</td>
              </tr>`
            )
            .join('');
          return `<p style="margin:12px 0 4px;font-size:14px;"><strong>Week of ${weekRange(w.weekStart)}</strong>: ${formatMinutesAsHours(w.minutes)}</p>
            <table style="border-collapse:collapse;width:100%;">${entries}</table>`;
        })
        .join('');
      return `<h3 style="margin:24px 0 4px;font-size:16px;">${escapeHtml(p.name)}: ${formatMinutesAsHours(p.minutes)} (${decimalHours(p.minutes)} hours)</h3>${weeks}`;
    })
    .join('');

  const noteHtml = input.note
    ? `<p style="font-size:14px;"><strong>Note:</strong> ${escapeHtml(input.note)}</p>`
    : '';

  const html = `<div style="font-family:Arial,sans-serif;color:#111827;max-width:720px;">
    <h2 style="font-size:20px;margin:0 0 8px;">Timesheet: ${period}</h2>
    <p style="font-size:14px;margin:0 0 4px;">Paid out on <strong>${formatDayKey(input.paidOn)}</strong>${
      input.approvedByName ? `, approved by ${escapeHtml(input.approvedByName)}` : ''
    }.</p>
    <p style="font-size:14px;margin:0 0 16px;">Total: <strong>${formatMinutesAsHours(totalMinutes)}</strong> (${decimalHours(totalMinutes)} hours) for ${input.people.length} ${input.people.length === 1 ? 'person' : 'people'}. Hours from before ${formatDayKey(input.periodStart)} are backlog that hadn't been paid yet.</p>
    ${noteHtml}
    <table style="border-collapse:collapse;width:100%;">
      <tr><th style="${head}">Person</th><th style="${head}">Email</th><th style="${head}text-align:right;">Hours</th><th style="${head}text-align:right;">Decimal</th></tr>
      ${summaryRows}
      <tr><td style="${cell}font-weight:600;">Total</td><td style="${cell}"></td><td style="${num}font-weight:600;">${formatMinutesAsHours(totalMinutes)}</td><td style="${num}font-weight:600;">${decimalHours(totalMinutes)}</td></tr>
    </table>
    <p style="font-size:14px;">A spreadsheet version (CSV) is attached.</p>
    ${details}
  </div>`;

  const text = [
    `Timesheet: ${period}`,
    `Paid out on ${formatDayKey(input.paidOn)}${input.approvedByName ? `, approved by ${input.approvedByName}` : ''}.`,
    input.note ? `Note: ${input.note}` : '',
    '',
    ...input.people.map(
      (p) => `${p.name}${p.email ? ` <${p.email}>` : ''}: ${formatMinutesAsHours(p.minutes)} (${decimalHours(p.minutes)} hours)`
    ),
    '',
    `Total: ${formatMinutesAsHours(totalMinutes)} (${decimalHours(totalMinutes)} hours)`,
    '',
    'A spreadsheet version (CSV) is attached.',
  ]
    .filter((line, i, all) => line !== '' || all[i - 1] !== '')
    .join('\n');

  return {
    subject,
    html,
    text,
    csv: buildTimesheetCsv(input.people),
    csvFilename: `timesheet-${input.periodStart}-to-${input.periodEnd}.csv`,
  };
}
