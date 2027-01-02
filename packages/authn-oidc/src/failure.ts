import { authnFailureResponse } from '@spinajs/authn-http';
import { HTTP_STATUS_CODE, NO_STORE, Redirect } from '@spinajs/http';
import type { Response } from '@spinajs/http';

import { clearFlowCookie } from './flow/cookie.js';

/** The one failure answer of the OIDC routes: 303 to `failurePath` for a navigation, else the 401 login failure body. */
export function failureResponse(navigation: boolean, failurePath: string, env: string | undefined, retryAfterSeconds?: number): Response {
  const cookies = [clearFlowCookie(env)];
  if (!navigation) return authnFailureResponse(retryAfterSeconds, cookies);
  const retryAfter = retryAfterSeconds === undefined ? [] : [{ Name: 'Retry-After', Value: String(retryAfterSeconds) }];
  return new Redirect(failurePath, HTTP_STATUS_CODE.SEE_OTHER, { Coockies: cookies, Headers: [NO_STORE, ...retryAfter] });
}
