import { checkOptions } from '@spinajs/configuration';
import { EmailConnectionOptions } from '@spinajs/email';

import { EmailSenderSmtp, SmtpConnectionOptions } from '../src/index.js';

/** A connection entry as `EmailService` hands it to the sender: checked by the options schema, with its defaults. */
export function smtpOptions(options: Partial<EmailConnectionOptions> = {}): SmtpConnectionOptions {
  return checkOptions(EmailSenderSmtp, { service: 'EmailSenderSmtp', name: 'orders-mail', ...options } as SmtpConnectionOptions);
}
