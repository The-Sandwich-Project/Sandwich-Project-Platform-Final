/**
 * Builds the daily SMS digest email from rows of sms_send_log.
 * Pure (no database, no sending) so it can be unit tested; the job that
 * claims rows and sends the email lives in ./sms-log.ts.
 */

export interface SmsDigestRow {
  sentAt: Date;
  recipientLast4: string | null;
  body: string;
  purpose: string | null;
  provider: string;
  success: boolean;
  error: string | null;
}

export interface SmsDigestGroup {
  purpose: string;
  body: string;
  sent: number;
  failed: number;
  /** '***1234' labels, in send order, deduplicated */
  recipients: string[];
  errors: string[];
  first: Date;
  last: Date;
}

export interface SmsDigestEmail {
  subject: string;
  text: string;
  html: string;
  total: number;
  failed: number;
}

const NAVY = '#236383';
const BODY_PREVIEW_CHARS = 600;

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!
  );
}

function recipientLabel(last4: string | null): string {
  return last4 ? `***${last4}` : 'unknown number';
}

function fmtEastern(d: Date): string {
  return d.toLocaleString('en-US', {
    timeZone: 'America/New_York',
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

function preview(body: string): string {
  return body.length > BODY_PREVIEW_CHARS ? `${body.slice(0, BODY_PREVIEW_CHARS)}…` : body;
}

/**
 * One group per distinct (purpose, message): an announcement to 40 people is
 * one entry listing 40 recipients, not 40 entries. Ordered by first send.
 */
export function groupSmsRows(rows: SmsDigestRow[]): SmsDigestGroup[] {
  const groups = new Map<string, SmsDigestGroup>();
  const sorted = [...rows].sort((a, b) => a.sentAt.getTime() - b.sentAt.getTime());
  for (const r of sorted) {
    const purpose = r.purpose?.trim() || 'Text message';
    const key = `${purpose}\u0000${r.body}`;
    let g = groups.get(key);
    if (!g) {
      g = { purpose, body: r.body, sent: 0, failed: 0, recipients: [], errors: [], first: r.sentAt, last: r.sentAt };
      groups.set(key, g);
    }
    if (r.success) g.sent++;
    else {
      g.failed++;
      if (r.error && !g.errors.includes(r.error)) g.errors.push(r.error);
    }
    const label = recipientLabel(r.recipientLast4) + (r.success ? '' : ' (failed)');
    if (!g.recipients.includes(label)) g.recipients.push(label);
    g.last = r.sentAt;
  }
  return [...groups.values()];
}

export function buildSmsDigestEmail(rows: SmsDigestRow[]): SmsDigestEmail {
  const groups = groupSmsRows(rows);
  const total = rows.length;
  const failed = rows.filter((r) => !r.success).length;
  const times = rows.map((r) => r.sentAt.getTime());
  const from = new Date(Math.min(...times));
  const to = new Date(Math.max(...times));

  const sentCount = total - failed;
  // "sent" counts only texts that went out; failures are counted separately.
  const countLabel = `${sentCount} ${sentCount === 1 ? 'text' : 'texts'}`;
  const subject = `[TSP App] Daily SMS digest — ${countLabel} sent${failed ? `, ${failed} failed` : ''}`;
  const windowLabel = `${fmtEastern(from)} – ${fmtEastern(to)} (Eastern)`;

  const textBlocks = groups.map((g) => {
    const when = g.first.getTime() === g.last.getTime() ? fmtEastern(g.first) : `${fmtEastern(g.first)} – ${fmtEastern(g.last)}`;
    return [
      `■ ${g.purpose}`,
      `  ${g.sent} sent${g.failed ? `, ${g.failed} failed` : ''} · ${when}`,
      `  To: ${g.recipients.join(', ')}`,
      ...(g.errors.length ? [`  Error: ${g.errors.join(' | ')}`] : []),
      `  Message: ${preview(g.body).replace(/\n/g, '\n           ')}`,
    ].join('\n');
  });

  const text = [
    `${countLabel} sent by the app${failed ? `, ${failed} failed` : ''}.`,
    `Covers ${windowLabel}.`,
    '',
    ...textBlocks.flatMap((b) => [b, '']),
    'Recipients show the last 4 digits only. This digest replaces the per-text monitoring emails.',
  ].join('\n');

  const htmlGroups = groups
    .map((g) => {
      const when = g.first.getTime() === g.last.getTime() ? fmtEastern(g.first) : `${fmtEastern(g.first)} – ${fmtEastern(g.last)}`;
      const border = g.failed ? '#e53e3e' : NAVY;
      return `
        <div style="border-left:4px solid ${border};background:#f8fafc;padding:12px 16px;margin:0 0 14px;border-radius:4px;">
          <div style="font-weight:bold;color:#1a202c;">${escapeHtml(g.purpose)}</div>
          <div style="color:#4a5568;font-size:14px;margin-top:2px;">
            ${g.sent} sent${g.failed ? `, <span style="color:#e53e3e;font-weight:bold;">${g.failed} failed</span>` : ''} · ${escapeHtml(when)}
          </div>
          <div style="color:#4a5568;font-size:14px;margin-top:4px;">To: ${escapeHtml(g.recipients.join(', '))}</div>
          ${g.errors.length ? `<div style="color:#e53e3e;font-size:14px;margin-top:4px;">Error: ${escapeHtml(g.errors.join(' | '))}</div>` : ''}
          <div style="white-space:pre-wrap;background:#fff;border:1px solid #e2e8f0;border-radius:4px;padding:10px;margin-top:8px;font-size:14px;">${escapeHtml(preview(g.body))}</div>
        </div>`;
    })
    .join('');

  const html = `
    <div style="font-family:Arial,sans-serif;max-width:720px;">
      <h2 style="color:${NAVY};margin-bottom:4px;">Daily SMS digest</h2>
      <p style="margin-top:0;"><strong>${countLabel}</strong> sent by the app${failed ? `, <strong style="color:#e53e3e;">${failed} failed</strong>` : ''}.</p>
      <p style="color:#666;font-size:14px;">Covers ${escapeHtml(windowLabel)}.</p>
      ${htmlGroups}
      <p style="color:#666;font-size:14px;">Recipients show the last 4 digits only. This digest replaces the per-text monitoring emails.</p>
    </div>`;

  return { subject, text, html, total, failed };
}
