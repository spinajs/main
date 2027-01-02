import { AuthenticationFailed, Forbidden, ResourceNotFound } from '@spinajs/exceptions';
import { withProblemFields } from '@spinajs/http';

const AUTHN_FAILURE = Object.freeze({ code: 'E_AUTH_FAILED', message: 'login or password incorrect' });

/**
 * The one 401 body of every authentication failure: login, MFA completion, inline re-authentication and the OIDC
 * callback. Also the body `@spinajs/http` makes of a thrown `authnFailed()` in production.
 */
export const AUTHN_FAILURE_BODY: Readonly<{ error: typeof AUTHN_FAILURE; message: string }> = Object.freeze({ error: AUTHN_FAILURE, message: AUTHN_FAILURE.message });

// withProblemFields lists `error` for the problem body, which gives { error, detail, ... }.

/** 401: no authenticated principal. */
export function unauthenticated(message: string): AuthenticationFailed {
  return withProblemFields(new AuthenticationFailed(message), { error: 'unauthenticated' });
}

/** 403: an authenticated caller (or a pending session) that the policy refuses; `code` is stable for clients. */
export function refused(code: string, message: string): Forbidden {
  return withProblemFields(new Forbidden(message), { error: code });
}

/** 404 with a stable code. */
export function notFound(code: string, message: string): ResourceNotFound {
  return withProblemFields(new ResourceNotFound(message), { error: code });
}

/** 401 with the A02 body. Never carries retry information (N3: no Retry-After on a throttled re-authentication). */
export function authnFailed(): AuthenticationFailed {
  return withProblemFields(new AuthenticationFailed(AUTHN_FAILURE.message), { error: AUTHN_FAILURE });
}

/** True for the error authnFailed() makes. */
export const isAuthnFailed = (err: unknown): boolean => err instanceof AuthenticationFailed && (err as { error?: unknown }).error === AUTHN_FAILURE;
