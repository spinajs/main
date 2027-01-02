import { Autoinject, NewInstance } from '@spinajs/di';
import { BasePolicy } from '@spinajs/http';
import type { IController, IRoute, Request } from '@spinajs/http';
import { Config } from '@spinajs/configuration';
import { isMfaFresh } from '@spinajs/authn';
import '@spinajs/authn/register-schema';
import { _check_arg, _gte, _integer, _is_number, isPlainObject } from '@spinajs/util';

import { clientOf } from '../../v3/client.js';
import { contextOf } from '../../v3/context.js';
import { FreshAuthentication } from '../../v3/fresh-authentication.js';
import { freshMfaRequired } from './errors.js';
import { ownSessionOf } from './principal.js';

/** The body field of an inline re-authentication on a FreshAuth route. */
export const REAUTH_PASSWORD_FIELD = 'reauthPassword';

function take(holder: unknown, field: string): unknown {
  if (!isPlainObject(holder) || !(field in holder)) return undefined;
  const value = holder[field];
  delete holder[field];
  return value;
}

/**
 * Takes the inline password off the request, and off `body`, the copy a body argument made, and returns it. The route
 * behind must not get the account password: a body-to-model copy or a request log could keep it. The raw bytes go too,
 * not a re-serialised copy that a route checking a signature would take for the client's; AuthnMiddleware read them for
 * HTTP signatures before.
 */
export function takePassword(req: Request, field: string, body?: unknown): unknown {
  if (isPlainObject(req.body) && field in req.body) delete (req as { rawBody?: unknown }).rawBody;
  const sent = take(req.body, field);
  return take(body, field) ?? sent;
}

export const checkMaxAge = (maxAgeSeconds: number | undefined): void => {
  if (maxAgeSeconds !== undefined) _check_arg(_is_number(_integer(), _gte(1)))(maxAgeSeconds, 'maxAgeSeconds');
};

/**
 * Passes for a session principal (principal.authn.sessionHandle is set) whose authn.authenticatedAt is at most maxAgeSeconds old,
 * or after an inline re-authentication in the same request (body field `reauthPassword`) through
 * AuthnService.reauthenticate(session, credentials, ctx) with purpose 'reauth'. Undefined maxAgeSeconds means
 * authn.freshAuth.maxAgeSeconds. Any other principal fails. `@Policy(FreshAuth, 600)` passes 600 to the constructor.
 */
@NewInstance()
export class FreshAuth extends BasePolicy {
  @Autoinject(FreshAuthentication)
  protected Fresh!: FreshAuthentication;

  constructor(public readonly maxAgeSeconds?: number) {
    super();
    checkMaxAge(maxAgeSeconds);
  }

  public async execute(req: Request, _action: IRoute, _instance: IController): Promise<void> {
    const client = clientOf(req);
    await this.Fresh.confirm(client, takePassword(req, REAUTH_PASSWORD_FIELD), contextOf(client, 'reauth', client.session?.handle), this.maxAgeSeconds);
  }
}

/**
 * Passes for a session principal whose second factor was verified at most maxAgeSeconds ago (authn.mfaAt; undefined:
 * authn.freshAuth.maxAgeSeconds), else 403 `fresh_mfa_required`: POST /auth/mfa/step-up, then try again. An identity
 * enrolled in no step enrols one first, or signs in with a passkey that verifies the user.
 */
@NewInstance()
export class FreshMfa extends BasePolicy {
  @Config('authn.freshAuth.maxAgeSeconds')
  protected DefaultMaxAgeSeconds: number;

  constructor(public readonly maxAgeSeconds?: number) {
    super();
    checkMaxAge(maxAgeSeconds);
  }

  public async execute(req: Request, _action: IRoute, _instance: IController): Promise<void> {
    const { authn } = ownSessionOf(clientOf(req));
    if (!isMfaFresh(authn, new Date(), this.maxAgeSeconds ?? this.DefaultMaxAgeSeconds)) throw freshMfaRequired();
  }
}

/**
 * FreshMfa for a caller enrolled in an MFA step, whatever authn.freshAuth.requireMfa says; an active session of an identity
 * enrolled in none passes, since it could never meet FreshMfa. For a route that gives out a second factor or takes one away.
 */
export class FreshMfaIfEnrolled extends BasePolicy {
  @Autoinject(FreshAuthentication)
  protected Fresh!: FreshAuthentication;

  public async execute(req: Request, _action: IRoute, _instance: IController): Promise<void> {
    await this.Fresh.confirmMfa(clientOf(req), new Date());
  }
}
