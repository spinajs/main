import { BadRequestResponse, ForbiddenResponse, HTTP_STATUS_CODE, NO_STORE, Ok, Unauthorized } from '@spinajs/http';
import type { ActionName } from '@spinajs/hooks';
import { hookRefusalOf } from '@spinajs/authn/hooks';
import type { ICookie, IResponseHeader } from '@spinajs/http';
import { AUTHN_FAILURE_BODY } from '@spinajs/authn/contracts';

// Also the body @spinajs/http makes of a thrown authnFailed() in production.
export { AUTHN_FAILURE_BODY };

export { NO_STORE };

/** @spinajs/http has no 202 response. */
export class AcceptedResponse<T = unknown> extends Ok<T> {
  protected _errorCode = HTTP_STATUS_CODE.ACCEPTED;
}

export const badRequest = (error: string, message: string): BadRequestResponse => new BadRequestResponse({ error, message }, { Headers: [NO_STORE] });

/** 403 (400 for a refused password or registration) `{ error: 'action_refused', code }`. */
export function hookRefusedAnswer(code: string, status: 400 | 403 = 403): ForbiddenResponse | BadRequestResponse {
  const body = { error: 'action_refused', code, message: 'the action was refused' };
  return status === 400 ? new BadRequestResponse(body, { Headers: [NO_STORE] }) : new ForbiddenResponse(body, { Headers: [NO_STORE] });
}

/**
 * The answer to a refusal by `action`'s own hooks; any other error, a nested action's refusal included, is rethrown.
 * `action` is a string: the service packages that declare most of these actions are not dependencies of this one.
 */
export function refusedByHook(err: unknown, action: string, status: 400 | 403 = 403): ForbiddenResponse | BadRequestResponse {
  const refusal = hookRefusalOf(err, action as ActionName);
  if (!refusal) throw err;
  return hookRefusedAnswer(refusal.code, status);
}

/** An instant to the second, as the credential tables keep it; null for none and for an invalid Date (a stored value no converter read). */
export const instant = (d: Date | undefined): string | null => (d && !Number.isNaN(d.getTime()) ? new Date(Math.floor(d.getTime() / 1000) * 1000).toISOString() : null);

/**
 * The 401 answer with AUTHN_FAILURE_BODY. `retryAfterSeconds` (a throttled login, A06) becomes Retry-After; a
 * re-authentication never passes it (N3). `cookies` lets a failed login clear the session it ended.
 */
export function authnFailureResponse(retryAfterSeconds?: number, cookies: readonly ICookie[] = []): Unauthorized {
  const headers: IResponseHeader[] = [NO_STORE];
  if (typeof retryAfterSeconds === 'number' && Number.isFinite(retryAfterSeconds)) headers.push({ Name: 'Retry-After', Value: String(Math.max(0, Math.ceil(retryAfterSeconds))) });
  return new Unauthorized({ error: { ...AUTHN_FAILURE_BODY.error }, message: AUTHN_FAILURE_BODY.message }, { Headers: headers, Coockies: [...cookies] });
}
