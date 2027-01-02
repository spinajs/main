import { TimeSpan, isValidDate } from '@spinajs/util';

import type { AuthnFacts } from '../contracts/principal.js';

/** Whether the login of `facts` is `maxMinutes` old. Unlike the lifetime in the store it does not start again when a session is reissued. */
export function beyondLifetime(facts: AuthnFacts, now: Date, maxMinutes: number): boolean {
  const at = facts.authenticatedAt;
  return !isValidDate(at) || now.getTime() - at.getTime() >= TimeSpan.fromMinutes(maxMinutes).totalMilliseconds;
}
