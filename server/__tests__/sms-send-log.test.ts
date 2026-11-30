import { withSendLog } from '../sms-providers/send-log';
import { buildSmsDigestEmail, groupSmsRows, type SmsDigestRow } from '../services/sms-digest';
import type { SMSMessage, SMSProvider, SMSResult } from '../sms-providers/types';
import type { SmsSendRecord } from '../services/sms-log';

class FakeTwilio implements SMSProvider {
  name = 'twilio';
  sent: SMSMessage[] = [];
  constructor(private result: SMSResult | Error) {}
  isConfigured() { return true; }
  validateConfig() { return { isValid: true, missingItems: [] }; }
  supportsVerification() { return true; }
  getClientSync() { return 'client'; }
  healthCheck() { return 'ok'; }
  async sendSMS(message: SMSMessage): Promise<SMSResult> {
    this.sent.push(message);
    if (this.result instanceof Error) throw this.result;
    return this.result;
  }
}

const flush = () => new Promise((r) => setImmediate(r));

describe('withSendLog', () => {
  it('records a successful send with its purpose and passes the result through', async () => {
    const records: SmsSendRecord[] = [];
    const inner = new FakeTwilio({ success: true, message: 'ok', messageId: 'SM123' });
    const provider = withSendLog(inner, async (r) => { records.push(r); });

    const result = await provider.sendSMS({ to: '+14045551234', body: 'Hi', purpose: 'Test SMS' });
    await flush();

    expect(result).toEqual({ success: true, message: 'ok', messageId: 'SM123' });
    expect(inner.sent).toHaveLength(1);
    expect(records).toEqual([
      { to: '+14045551234', body: 'Hi', purpose: 'Test SMS', provider: 'twilio', success: true, providerMessageRef: 'SM123', error: undefined },
    ]);
  });

  it('records a failed result', async () => {
    const records: SmsSendRecord[] = [];
    const provider = withSendLog(new FakeTwilio({ success: false, message: 'Bad number', error: 'invalid' }), async (r) => { records.push(r); });
    await provider.sendSMS({ to: '+14045551234', body: 'Hi' });
    await flush();
    expect(records[0]).toMatchObject({ success: false, error: 'invalid' });
  });

  it('records a thrown send and still throws it', async () => {
    const records: SmsSendRecord[] = [];
    const provider = withSendLog(new FakeTwilio(new Error('network down')), async (r) => { records.push(r); });
    await expect(provider.sendSMS({ to: '+14045551234', body: 'Hi' })).rejects.toThrow('network down');
    await flush();
    expect(records[0]).toMatchObject({ success: false, error: 'network down' });
  });

  it('never lets a recording failure break the send', async () => {
    const provider = withSendLog(new FakeTwilio({ success: true, message: 'ok' }), async () => { throw new Error('db down'); });
    await expect(provider.sendSMS({ to: '+14045551234', body: 'Hi' })).resolves.toMatchObject({ success: true });
    await flush();
  });

  it('keeps the provider usable like the real class', () => {
    const provider = withSendLog(new FakeTwilio({ success: true, message: 'ok' }), async () => {});
    expect(provider.name).toBe('twilio');
    expect('healthCheck' in provider).toBe(true);
    expect((provider as FakeTwilio).getClientSync()).toBe('client');
    expect(provider.isConfigured()).toBe(true);
  });
});

describe('daily SMS digest email', () => {
  const at = (iso: string) => new Date(iso);
  const row = (over: Partial<SmsDigestRow>): SmsDigestRow => ({
    sentAt: at('2026-11-30T14:00:00Z'),
    recipientLast4: '1234',
    body: 'Reminder',
    purpose: 'Weekly reminder - Alpha',
    provider: 'twilio',
    success: true,
    error: null,
    ...over,
  });

  it('groups the same message to many people into one entry', () => {
    const groups = groupSmsRows([
      row({ recipientLast4: '1111' }),
      row({ recipientLast4: '2222', sentAt: at('2026-11-30T14:01:00Z') }),
      row({ recipientLast4: '3333', success: false, error: 'Unreachable' }),
      row({ purpose: 'Test SMS', body: 'Test' }),
    ]);
    expect(groups).toHaveLength(2);
    expect(groups[0]).toMatchObject({ purpose: 'Weekly reminder - Alpha', sent: 2, failed: 1, errors: ['Unreachable'] });
    expect(groups[0].recipients).toEqual(['***1111', '***3333 (failed)', '***2222']);
  });

  it('counts only successful texts as sent', () => {
    const email = buildSmsDigestEmail([row({}), row({ success: false, error: 'x' })]);
    expect(email.subject).toBe('[TSP App] Daily SMS digest — 1 text sent, 1 failed');
    expect(email.text).toContain('1 text sent by the app, 1 failed.');
    expect(email.total).toBe(2);
    expect(email.failed).toBe(1);
  });

  it('says 0 sent when every text failed', () => {
    const email = buildSmsDigestEmail([row({ success: false }), row({ success: false, recipientLast4: '9999' })]);
    expect(email.subject).toBe('[TSP App] Daily SMS digest — 0 texts sent, 2 failed');
  });

  it('escapes message text in the HTML', () => {
    const email = buildSmsDigestEmail([row({ body: '<script>alert(1)</script> & co' })]);
    expect(email.html).not.toContain('<script>');
    expect(email.html).toContain('&lt;script&gt;alert(1)&lt;/script&gt; &amp; co');
  });

  it('labels a text with no purpose', () => {
    const email = buildSmsDigestEmail([row({ purpose: null })]);
    expect(email.text).toContain('■ Text message');
    expect(email.subject).toBe('[TSP App] Daily SMS digest — 1 text sent');
  });
});
