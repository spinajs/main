import type { Unauthorized } from '@spinajs/http';

import { conflict, freshAuthRefusal, unauthenticated } from '../policies/v3/errors.js';
import { authnFailureResponse } from '../v3/responses.js';

// The answers of the 3.0 MFA enrolment routes. No answer but the one that hands it out, no error message
// and no event carries a provisioning URI, a recovery code or a password.

export type TotpRefusal = 'no_session' | 'not_fresh' | 'enrolled' | 'not_begun' | 'not_enrolled' | 'invalid_code' | 'throttled';

const CONFLICTS: Readonly<Record<string, [string, string]>> = {
  enrolled: ['mfa_enrolled', 'TOTP is already enrolled; disable it first'],
  not_begun: ['mfa_not_begun', 'no TOTP enrolment was begun'],
  not_enrolled: ['mfa_not_enrolled', 'TOTP is not enrolled'],
};

/**
 * The answer to a TotpService refusal. A wrong code and a failed re-authentication give the login failure body,
 * every other refusal is thrown. A throttled code check adds Retry-After, as MFA verify does: the mfa throttle keys name
 * the caller's own identity, so the header tells the owner nothing new. A throttled re-authentication sends none: TotpService reports it as
 * `not_fresh`, without retry information.
 */
export function totpRefusal(code: TotpRefusal, o: { reauthTried: boolean; retryAfterSeconds?: number }): Unauthorized {
  switch (code) {
    case 'no_session':
      throw unauthenticated('the session has ended');
    case 'not_fresh':
      if (o.reauthTried) return authnFailureResponse();
      throw freshAuthRefusal('fresh_auth_required');
    case 'invalid_code':
      return authnFailureResponse();
    case 'throttled':
      return authnFailureResponse(o.retryAfterSeconds);
    default:
      throw conflict(...CONFLICTS[code]);
  }
}
