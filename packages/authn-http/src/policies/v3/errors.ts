import { AuthenticationFailed, BadRequest, Forbidden, ResourceDuplicated, ResourceNotFound } from '@spinajs/exceptions';
import { withProblemFields } from '@spinajs/http';
import { AUTHN_FAILURE_BODY } from '@spinajs/authn/contracts';

/** The `error` of a failed authentication's body (A02); a failed inline re-authentication answers it too. */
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

/** 401 with the A02 body. Never carries retry information (N3: no Retry-After on a throttled re-authentication). */
export function authnFailed(): AuthenticationFailed {
  return withProblemFields(new AuthenticationFailed(AUTHN_FAILURE.message), { error: AUTHN_FAILURE });
}

/** True for the error authnFailed() makes. */
export const isAuthnFailed = (err: unknown): boolean => err instanceof AuthenticationFailed && (err as { error?: unknown }).error === AUTHN_FAILURE;
