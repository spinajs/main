import { DI } from '@spinajs/di';
import { Log } from '@spinajs/log-common';

/** The logger 'cache' when a Log is registered, as in `@spinajs/cache`; nothing otherwise. */
export function warnCache(fields: Record<string, unknown>, message: string): void {
  try {
    if (DI.check(Log)) DI.resolve(Log, ['cache']).warn(fields, message);
  } catch {
    // A cache failure must not become an error through its log line.
  }
}
