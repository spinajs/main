import { AuthenticationFailed, Forbidden } from '@spinajs/exceptions';
import { withProblemFields } from '@spinajs/http';
import { AUTHN_FAILURE_BODY } from '@spinajs/authn/contracts';
import type { FreshAuthCode } from '@spinajs/authn';

/** The `error` of a failed authentication's body; a failed inline re-authentication answers it too. */
export const AUTHN_FAILURE = AUTHN_FAILURE_BODY.error;

// withProblemFields lists `error` for the problem body, which gives { error, detail, ... }.

/** 401: no authenticated principal. */
export function unauthenticated(message: string): AuthenticationFailed {
  return withProblemFields(new AuthenticationFailed(message), { error: 'unauthenticated' });
}

/** 403: an authenticated caller (or a pending session) that the policy refuses; `code` is stable for clients. */
export function refused(code: string, message: string): Forbidden {
  return withProblemFields(new Forbidden(message), { error: code });
}

/** 403 for a caller that answered no MFA step lately: POST /auth/mfa/step-up, then try again. */
export const freshMfaRequired = (): Forbidden => refused('fresh_mfa_required', 'this route needs the second factor again');

/** 401 with the login failure body. Never carries retry information, also when a re-authentication was throttled. */
export function authnFailed(): AuthenticationFailed {
  return withProblemFields(new AuthenticationFailed(AUTHN_FAILURE.message), { error: AUTHN_FAILURE });
}

/** The error of a route for what FreshAuthCheck finds missing. */
export function freshAuthRefusal(code: FreshAuthCode): Error {
  if (code === 'reauth_failed') return authnFailed();
  return code === 'fresh_mfa_required' ? freshMfaRequired() : refused(code, 'this route needs a recent login or the password');
}

/** True for the error authnFailed() makes. */
export const isAuthnFailed = (err: unknown): boolean => err instanceof AuthenticationFailed && (err as { error?: unknown }).error === AUTHN_FAILURE;
