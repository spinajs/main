import { AuthenticationFailed, BadRequest, Forbidden, ResourceDuplicated, ResourceNotFound } from '@spinajs/exceptions';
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

/** 400: the input is refused; `fields` join the body. */
export function malformed(code: string, message: string, fields: Readonly<Record<string, unknown>> = {}): BadRequest {
  return withProblemFields(new BadRequest(message), { error: code, ...fields });
}

/** 404 with a stable code. */
export function notFound(code: string, message: string): ResourceNotFound {
  return withProblemFields(new ResourceNotFound(message), { error: code });
}

/** 409 with a stable code. */
export function conflict(code: string, message: string): ResourceDuplicated {
  return withProblemFields(new ResourceDuplicated(message), { error: code });
}

/** 403 (400 for a refused password or registration) `action_refused`, with the hook's own code in `code`. */
export function hookRefused(code: string, status: 400 | 403 = 403): BadRequest | Forbidden {
  const message = 'the action was refused';
  return withProblemFields(status === 400 ? new BadRequest(message) : new Forbidden(message), { error: 'action_refused', code });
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
