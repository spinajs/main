import { Autoinject, Container, LazyInject, NewInstance } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';
import { BasePolicy } from '@spinajs/http';
import type { IController, IRoute, Request, Unauthorized } from '@spinajs/http';
import { Config } from '@spinajs/configuration';
import { FreshAuthCheck, isMfaFresh } from '@spinajs/authn';
import '@spinajs/authn/register-schema';
import type { AuthnContext, AuthnFacts, Credentials, Session } from '@spinajs/authn/contracts';
import { _check_arg, _gte, _integer, _is_number, isPlainObject } from '@spinajs/util';

import { clientOf } from '../../v3/client.js';
import type { AuthnClientContext } from '../../v3/client.js';
import { contextOf } from '../../v3/context.js';
import { authnFailureResponse } from '../../v3/responses.js';
import { authnFailed, isAuthnFailed, refused } from './errors.js';
import { authenticatedPrincipal, isSessionPrincipal } from './principal.js';

/** The body field of an inline re-authentication on a FreshAuth route. */
export const REAUTH_PASSWORD_FIELD = 'reauthPassword';

/**
 * Removes the inline re-authentication from the body and returns it. The route behind must not get the account password:
 * a body-to-model copy or a request log could keep it. The raw bytes go too, not a re-serialised copy that a route
 * checking a signature would take for the client's; AuthnMiddleware read them for HTTP signatures before any policy ran.
 */
export function takeReauthPassword(req: Request): unknown {
  const body: unknown = req.body;
  if (!isPlainObject(body) || !(REAUTH_PASSWORD_FIELD in body)) return undefined;
  const password = body[REAUTH_PASSWORD_FIELD];
  delete body[REAUTH_PASSWORD_FIELD];
  delete (req as { rawBody?: unknown }).rawBody;
  return password;
}

/**
 * Fresh authentication for this request: the session principal authenticated within `maxAgeSeconds` (default
 * authn.freshAuth.maxAgeSeconds), or `password` re-authenticates its identity with purpose 'reauth', counted in the reauth
 * throttle. 401 without a principal, or after a failed or throttled re-authentication (the login failure body, no retry
 * information); 403 for a per-request principal, an impersonation (never fresh) or a stale session without a password.
 * Under authn.freshAuth.requireMfa an identity enrolled in an MFA step gets 403 `fresh_mfa_required` first, unless it
 * answered a step within the same age.
 * Routes that take the password in their own body (role switch, impersonation) call it with that password. Answers the
 * credentials it verified, or null when the session was fresh without them.
 */
export async function assertFreshAuth(container: IContainer, req: Request, maxAgeSeconds?: number, password?: unknown): Promise<Credentials | null> {
  const client = clientOf(req);
  return await freshAuthOf(container, client, contextOf(client, 'reauth', client.session?.handle), maxAgeSeconds, password);
}

/** The caller's active session and its facts, or the refusal of a caller that can never be fresh. */
function ownSessionOf(client: AuthnClientContext): { authn: AuthnFacts; session: Session } {
  const principal = authenticatedPrincipal(client);
  const authn = principal.authn;
  const session = client.session;
  if (!authn || !isSessionPrincipal(principal) || session?.handle.state !== 'active') throw refused('session_required', 'fresh authentication needs a session');
  if (authn.impersonator !== undefined) throw refused('impersonating', 'no fresh authentication while impersonating another user');
  return { authn, session };
}

const freshMfaRequired = () => refused('fresh_mfa_required', 'this route needs the second factor again');

/**
 * 403 `fresh_mfa_required` when the session's identity is enrolled in an MFA step and answered none within
 * authn.freshAuth.maxAgeSeconds, whatever authn.freshAuth.requireMfa says: for a route that gives out a second factor or
 * takes one away. An identity enrolled in no step passes.
 */
export async function assertRequiredMfa(container: IContainer, session: Session): Promise<void> {
  if (await (await container.resolve(FreshAuthCheck)).lacksRecentMfa(session.identity, session.facts, new Date())) throw freshMfaRequired();
}

/** assertFreshAuth for the caller of a route handler. */
export async function freshAuthOf(container: IContainer, client: AuthnClientContext, request: AuthnContext, maxAgeSeconds?: number, password?: unknown): Promise<Credentials | null> {
  const { session } = ownSessionOf(client);
  // The time of the request: with a later one the audit puts the action before the password that allowed it, and the
  // throttle refuses a second check of the password.
  const answer = await (await container.resolve(FreshAuthCheck)).confirm(session, password, { ...request, purpose: 'reauth' }, maxAgeSeconds);
  if (answer.ok) return answer.credentials ?? null;
  if (answer.code === 'reauth_failed') throw authnFailed();
  if (answer.code === 'fresh_mfa_required') throw freshMfaRequired();
  throw refused(answer.code, 'this route needs a recent login or the password');
}

/**
 * freshAuthOf for a route handler, `password` taken from its body DTO: a failed re-authentication becomes the login
 * failure answer, since the thrown error's body carries a stack outside production. In the handler, not as a FreshAuth
 * policy: http runs every policy of a route at once, so the policy would verify a password while a gate answers 404.
 */
export async function freshAuthOrAnswer(container: IContainer, client: AuthnClientContext, ctx: AuthnContext, password: unknown): Promise<{ credentials: Credentials | null } | { answer: Unauthorized }> {
  try {
    return { credentials: await freshAuthOf(container, client, ctx, undefined, password) };
  } catch (err) {
    if (isAuthnFailed(err)) return { answer: authnFailureResponse() };
    throw err;
  }
}

const checkMaxAge = (maxAgeSeconds: number | undefined): void => {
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
  @Autoinject(Container)
  protected Container!: IContainer;

  constructor(public readonly maxAgeSeconds?: number) {
    super();
    checkMaxAge(maxAgeSeconds);
  }

  public async execute(req: Request, _action: IRoute, _instance: IController): Promise<void> {
    await assertFreshAuth(this.Container, req, this.maxAgeSeconds, takeReauthPassword(req));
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
  @LazyInject(FreshAuthCheck)
  protected Check!: Promise<FreshAuthCheck>;

  public async execute(req: Request, _action: IRoute, _instance: IController): Promise<void> {
    const { session } = ownSessionOf(clientOf(req));
    if (await (await this.Check).lacksRecentMfa(session.identity, session.facts, new Date())) throw freshMfaRequired();
  }
}
