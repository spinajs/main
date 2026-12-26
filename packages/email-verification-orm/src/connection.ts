import { Configuration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import '@spinajs/email-verification/register-schema';
import { InvalidOperation } from '@spinajs/exceptions';

export const DEFAULT_ORM_CONNECTION = 'email-verification-connection';

export function ormConnection(): string {
  const cfg = DI.get(Configuration) as Configuration | undefined;
  if (!cfg) {
    throw new InvalidOperation('emailVerification.orm.connection is read before the configuration is resolved');
  }
  return cfg.get<string>('emailVerification.orm.connection');
}
