import type { IContainer } from '@spinajs/di';
import { Configuration } from '@spinajs/configuration';
import { InvalidOperation } from '@spinajs/exceptions';
import { InlineAuthnMailDispatcher } from '@spinajs/authn-local';
import type { AuthnMailDispatcher } from '@spinajs/authn-local';
import { QueueAuthnMailDispatcher } from '@spinajs/authn-local/queue';
import '@spinajs/authn-local/register-schema';

import { checkAuthnMailRouting } from './check.js';

/**
 * The `AuthnMailDispatcher` for `authn.local.mail.delivery`. A factory because bootstrappers run before the configuration
 * loads: it runs when the password service is built, which then fails on a queue route that loses mails (D12).
 */
export function authnMailDispatcher(container: IContainer): AuthnMailDispatcher | Promise<AuthnMailDispatcher> {
  const config = container.get(Configuration);
  if (!config) {
    throw new InvalidOperation('The authn mail dispatcher reads authn.local.mail.delivery, and no Configuration is resolved');
  }
  if (config.get<string>('authn.local.mail.delivery') === 'inline') {
    return container.resolve(InlineAuthnMailDispatcher);
  }
  checkAuthnMailRouting(config);
  return new QueueAuthnMailDispatcher();
}
