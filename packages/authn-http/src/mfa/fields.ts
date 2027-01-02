import type { IContainer } from '@spinajs/di';
import type { Unauthorized } from '@spinajs/http';
import { FreshAuthCheck } from '@spinajs/authn';
import type { AuthnContext, Credentials, Session } from '@spinajs/authn/contracts';

import { authnFailed, conflict, unauthenticated } from '../policies/v3/errors.js';
import { PASSWORD_HARD_CAP, freshAuthRefusal } from '../policies/v3/fresh-auth.js';
import { authnFailureResponse } from '../v3/responses.js';

// The re-authentication and the answers of the 3.0 MFA enrolment routes. No answer but the one that hands it out, no error message
// and no event carries a provisioning URI, a recovery code or a password.

/**
 * The inline re-authentication of an MFA route (A13): no credentials without `password` or for a pending session
 * (TotpService then needs a fresh session), the password credentials of the session's identity, or the login failure for a
 * password that can never verify. TotpService verifies the credentials only when an active session is not fresh: one check,
 * counted in the reauth throttle.
 */
export async function reauthOf(container: IContainer, ctx: AuthnContext, session: Session, password: unknown): Promise<Credentials | undefined> {
  if (typeof password !== 'string' || password === '') return undefined;
  // An over-long password is a failed attempt even for a pending session.
  if (password.length <= PASSWORD_HARD_CAP && session.handle.state !== 'active') return undefined;
  const credentials = await (await container.resolve(FreshAuthCheck)).passwordCredentials(session, password, ctx);
  if (!credentials) throw authnFailed();
  return credentials;
}

export type TotpRefusal = 'no_session' | 'not_fresh' | 'enrolled' | 'not_begun' | 'not_enrolled' | 'invalid_code' | 'throttled';

const CONFLICTS: Readonly<Record<string, [string, string]>> = {
  enrolled: ['mfa_enrolled', 'TOTP is already enrolled; disable it first'],
  not_begun: ['mfa_not_begun', 'no TOTP enrolment was begun'],
  not_enrolled: ['mfa_not_enrolled', 'TOTP is not enrolled'],
};

/**
 * The answer to a TotpService refusal: the login failure body (A02) for a wrong code and a failed re-authentication, a
 * thrown error for the rest. A throttled code check adds Retry-After, as MFA verify does: the mfa throttle keys name the caller's own identity,
 * so the header tells the owner nothing new. A throttled re-authentication sends none (N3): TotpService reports it as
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
