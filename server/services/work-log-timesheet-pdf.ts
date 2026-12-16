import { jsPDF } from 'jspdf';
import { autoTable } from 'jspdf-autotable';
import { formatMinutesAsHours, type PayRunPerson } from '@shared/work-log-pay';
import { formatDayKey } from './work-log-pay-email';

type Payment = { userId: string; status: string; paidOn: string | null };

export function buildTimesheetPdf(
  run: { id: number; periodStart: string; periodEnd: string; isHistorical: boolean; paymentRecordedAt: Date | null },
  people: PayRunPerson[],
  payments: Payment[]
) {
  const pdf = new jsPDF({ unit: 'pt', format: 'letter' });
  const margin = 44;
  const forRecords = !!run.paymentRecordedAt || payments.some((payment) => payment.status !== 'pending');
  const statuses = new Map(payments.map((payment) => [payment.userId, payment]));
  const total = people.reduce((sum, person) => sum + person.logs.reduce((minutes, log) => minutes + log.minutes, 0), 0);

  const workDates = run.isHistorical
    ? people.flatMap((person) => person.logs.map((log) => log.workDate)).sort()
    : [];
  const firstDay = workDates[0] ?? run.periodStart;
  const lastDay = workDates.at(-1) ?? run.periodEnd;

  pdf.setFontSize(20);
  pdf.text('Timesheet', margin, 52);
  pdf.setFontSize(11);
  pdf.text(`${run.isHistorical ? 'Dates worked' : 'Pay period'}: ${formatDayKey(firstDay)} to ${formatDayKey(lastDay)}`, margin, 73);
  pdf.text(`Total hours: ${formatMinutesAsHours(total)}`, margin, 91);
  pdf.text(forRecords ? 'Payment record for your files' : 'Approved hours', margin, 109);

  autoTable(pdf, {
    startY: 126,
    margin: { left: margin, right: margin, top: 38, bottom: 42 },
    head: [['Name', 'Date worked', 'Hours logged']],
    body: people.flatMap((person) => {
      const payment = statuses.get(person.userId);
      const paid = payment?.status === 'paid' && payment.paidOn
        ? ` (paid ${formatDayKey(payment.paidOn)})`
        : '';
      const minutes = person.logs.reduce((sum, log) => sum + log.minutes, 0);
      return [
        ...[...person.logs].reverse().map((log) => [
          person.name,
          `${formatDayKey(log.workDate)}${!run.isHistorical && log.workDate < run.periodStart ? ' (earlier period)' : ''}`,
          formatMinutesAsHours(log.minutes),
        ]),
        [
          { content: `${person.name} total${paid}`, colSpan: 2, styles: { fontStyle: 'bold' as const } },
          { content: formatMinutesAsHours(minutes), styles: { fontStyle: 'bold' as const } },
        ],
      ];
    }),
    styles: { fontSize: 10, cellPadding: 6 },
    headStyles: { fillColor: [28, 88, 112] },
    columnStyles: { 2: { halign: 'right' } },
  });

  const fileName = `timesheet-${run.id}-${run.periodStart}-to-${run.periodEnd}.pdf`;
  return { fileName, content: Buffer.from(pdf.output('arraybuffer')) };
}
