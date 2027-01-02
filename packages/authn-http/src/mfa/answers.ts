import { Conflict, ForbiddenResponse, Unauthorized } from '@spinajs/http';
import type { Response } from '@spinajs/http';

import { NO_STORE, authnFailureResponse } from '../v3/responses.js';

// The answers of the 3.0 MFA enrolment routes. No answer but the one that hands it out, no error message
// and no event carries a provisioning URI, a recovery code or a password.

export type TotpRefusal = 'no_session' | 'not_fresh' | 'enrolled' | 'not_begun' | 'not_enrolled' | 'invalid_code' | 'throttled';

const CONFLICTS: Readonly<Record<string, [string, string]>> = {
  enrolled: ['mfa_enrolled', 'TOTP is already enrolled; disable it first'],
  not_begun: ['mfa_not_begun', 'no TOTP enrolment was begun'],
  not_enrolled: ['mfa_not_enrolled', 'TOTP is not enrolled'],
};

/**
 * The answer to a TotpService refusal. A wrong code and a failed re-authentication give the login failure body;
 * a throttled code check adds Retry-After, as MFA verify does: the mfa throttle keys name the caller's own identity,
 * so the header tells the owner nothing new. A throttled re-authentication sends none: TotpService reports it as
 * `not_fresh`, without retry information.
 */
export function totpRefusal(code: TotpRefusal, o: { reauthTried: boolean; retryAfterSeconds?: number }): Response {
  switch (code) {
    case 'no_session':
      return new Unauthorized({ error: 'unauthenticated', message: 'the session has ended' }, { Headers: [NO_STORE] });
    case 'not_fresh':
      return o.reauthTried ? authnFailureResponse() : new ForbiddenResponse({ error: 'fresh_auth_required', message: 'this route needs a recent login or the password' }, { Headers: [NO_STORE] });
    case 'invalid_code':
      return authnFailureResponse();
    case 'throttled':
      return authnFailureResponse(o.retryAfterSeconds);
    default: {
      const [error, message] = CONFLICTS[code];
      return new Conflict({ error, message }, { Headers: [NO_STORE] });
    }
  }
}
