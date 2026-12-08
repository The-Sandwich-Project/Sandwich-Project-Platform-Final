/**
 * Records every text a provider sends in sms_send_log (for the admin's daily
 * SMS digest; see server/services/sms-log.ts).
 *
 * A Proxy rather than a wrapper object: callers rely on the real provider's
 * shape ('healthCheck' in provider, provider.name, casting to TwilioProvider
 * for getClientSync()), so only sendSMS is intercepted and everything else
 * passes straight through.
 */

import type { SMSMessage, SMSProvider, SMSResult } from './types';
import type { SmsSendRecord } from '../services/sms-log';

export type SmsSendRecorder = (record: SmsSendRecord) => Promise<void>;

async function defaultRecorder(record: SmsSendRecord): Promise<void> {
  // Imported lazily so loading a provider doesn't open a database connection.
  const { recordSmsSend } = await import('../services/sms-log');
  await recordSmsSend(record);
}

function providerKey(name: string): SmsSendRecord['provider'] {
  return name === 'phone_gateway' ? 'phone_gateway' : 'twilio';
}

export function withSendLog<T extends SMSProvider>(
  provider: T,
  record: SmsSendRecorder = defaultRecorder
): T {
  const save = (message: SMSMessage, fields: Pick<SmsSendRecord, 'success' | 'providerMessageRef' | 'error'>) =>
    // Recording never delays or breaks the send.
    record({
      to: message.to,
      body: message.body,
      purpose: message.purpose,
      provider: providerKey(provider.name),
      ...fields,
    }).catch(() => undefined);

  return new Proxy(provider, {
    get(target, prop, receiver) {
      if (prop !== 'sendSMS') {
        const value = Reflect.get(target, prop, target);
        return typeof value === 'function' ? value.bind(target) : value;
      }
      return async (message: SMSMessage): Promise<SMSResult> => {
        try {
          const result = await target.sendSMS(message);
          void save(message, {
            success: result.success,
            providerMessageRef: result.messageId,
            error: result.success ? undefined : result.error || result.message,
          });
          return result;
        } catch (error) {
          void save(message, { success: false, error: (error as Error)?.message || String(error) });
          throw error;
        }
      };
    },
  });
}
