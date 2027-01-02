import { BadRequestResponse, HTTP_STATUS_CODE, NO_STORE, Ok, OnError, Unauthorized, documentedAnswer } from '@spinajs/http';
import { ActionHookFailed, ActionRefused } from '@spinajs/hooks';
import type { ActionName } from '@spinajs/hooks';
import { hookRefusalOf } from '@spinajs/authn/hooks';
import type { ICookie, IResponseHeader } from '@spinajs/http';
import { AUTHN_FAILURE_BODY } from '@spinajs/authn/contracts';

import { hookRefused } from '../policies/v3/errors.js';

// Also the body @spinajs/http makes of a thrown authnFailed() in production.
export { AUTHN_FAILURE_BODY };

/** 202 `{ Ok: true }`, the same whether or not anything was sent. */
export const accepted = (): Ok => new Ok({ Ok: true }, { StatusCode: HTTP_STATUS_CODE.ACCEPTED });

/** @spinajs/http has no 429 response; like its ForbiddenResponse, a client error over the badRequest template. */
export class TooManyRequestsResponse<T = unknown> extends BadRequestResponse<T> {
  protected _errorCode = HTTP_STATUS_CODE.TOO_MANY_REQUESTS;
}

/**
 * A 429 `{ error: 'throttled', message }` with Retry-After, marked for API documents as the `AuthnError`
 * it sends.
 */
export const throttled = (message: string): ((retryAfterSeconds: number) => TooManyRequestsResponse) =>
  documentedAnswer(
    (retryAfterSeconds: number): TooManyRequestsResponse =>
      new TooManyRequestsResponse({ error: 'throttled', message }, { Headers: [{ Name: 'Retry-After', Value: String(Math.max(0, Math.ceil(retryAfterSeconds))) }] }),
    { status: 429, description: 'Too many attempts', type: 'AuthnError', retryAfter: true },
  );

/**
 * Answers a refusal by `action`'s own hooks with 403 `action_refused`; any other error, a nested action's refusal
 * included, goes on. `action` is a string: the service packages that declare most of these actions are not dependencies
 * of this one.
 */
export const OnHookRefusal = (action: string): ReturnType<typeof OnError> =>
  OnError(
    [ActionRefused, ActionHookFailed],
    (err) => {
      const refusal = hookRefusalOf(err, action as ActionName);
      return refusal ? hookRefused(refusal.code) : undefined;
    },
    { stages: ['action'] },
  );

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
