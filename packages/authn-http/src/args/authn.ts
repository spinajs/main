import type * as express from 'express';
import { Config } from '@spinajs/configuration';
import { Autoinject, Container } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';
import { AuthenticationFailed } from '@spinajs/exceptions';
import { OnError, Parameter, Route, RouteArgs, parseOrigin, requestOrigin, requestProxyTrust } from '@spinajs/http';
import type { IRoute, IRouteArgsResult, IRouteCall, IRouteParameter, Request } from '@spinajs/http';
import type { AuthnContext } from '@spinajs/authn/contracts';
import { _check_arg, _is_string, _non_empty } from '@spinajs/util';

import '../register-schema.js';
import type { AuthnIdentity } from '../api.js';
import { AuthnInput } from '../dto/base.js';
import { reauthOf } from '../mfa/fields.js';
import { isAuthnFailed } from '../policies/v3/errors.js';
import { freshAuthOf } from '../policies/v3/fresh-auth.js';
import { authenticatedPrincipal } from '../policies/v3/principal.js';
import { activeSession, currentSession, pendingSession } from '../policies/v3/session-state.js';
import { clientOf } from '../v3/client.js';
import { contextOf } from '../v3/context.js';
import { authnFailureResponse } from '../v3/responses.js';

// DI keys classes by name (N8a-D2), so these are named apart from any other route arg. @spinajs/http resolves a route
// arg by this name from the root container; registerAuthnHttpV3 registers them there.

/**
 * Resolves to the AuthnIdentity of req.storage.AuthnPrincipal, or null without a principal (a pending session gives null).
 * Like Authenticated, it counts a principal only when `authenticated` is true.
 */
export class AuthnIdentityArg extends RouteArgs {
  public async extract(callData: IRouteCall, _args: unknown[], _param: IRouteParameter, req: Request): Promise<IRouteArgsResult> {
    const principal = req.storage.AuthnPrincipal;
    const identity: AuthnIdentity | null = principal?.authenticated === true && principal.authn ? { identity: { type: principal.type, id: principal.id }, facts: principal.authn } : null;
    return { CallData: callData, Args: identity };
  }
}

/** Resolves to the SessionHandle of req.storage.AuthnSession, pending included, or null. Not authentication: check handle.state. */
export class AuthnSessionArg extends RouteArgs {
  public async extract(callData: IRouteCall, _args: unknown[], _param: IRouteParameter, req: Request): Promise<IRouteArgsResult> {
    return { CallData: callData, Args: req.storage.AuthnSession?.handle ?? null };
  }
}

/** Resolves to the raw id of the restored session (pending included, so not authentication), or null. Never log or return it. */
export class AuthnSessionIdArg extends RouteArgs {
  public async extract(callData: IRouteCall, _args: unknown[], _param: IRouteParameter, req: Request): Promise<IRouteArgsResult> {
    return { CallData: callData, Args: req.storage.AuthnSession?.handle.id ?? null };
  }
}

/** Resolves to the value under the parameter's `key` in the restored session's data, or undefined. Pending sessions included. */
export class AuthnSessionDataArg extends RouteArgs {
  public async extract(callData: IRouteCall, _args: unknown[], param: IRouteParameter, req: Request): Promise<IRouteArgsResult> {
    const key = (param.Options as { key?: unknown } | undefined)?.key;
    return { CallData: callData, Args: typeof key === 'string' ? req.storage.AuthnSession?.data.get(key) : undefined };
  }
}

/** Resolves to the AuthnClientContext of the request: its ClientIp, user agent, restored session and principal. */
export class AuthnClientContextArg extends RouteArgs {
  public async extract(callData: IRouteCall, _args: unknown[], _param: IRouteParameter, req: Request): Promise<IRouteArgsResult> {
    return { CallData: callData, Args: clientOf(req) };
  }
}

interface RequestContextOptions {
  readonly purpose: AuthnContext['purpose'];
  readonly session?: false;
}

/** Resolves to the AuthnContext of the request for one purpose: ClientIp, user agent, the current time and the handle of its session. */
export class AuthnRequestContextArg extends RouteArgs {
  public async extract(callData: IRouteCall, _args: unknown[], param: IRouteParameter, req: Request): Promise<IRouteArgsResult> {
    const { purpose, session } = param.Options as RequestContextOptions;
    const client = clientOf(req);
    return { CallData: callData, Args: contextOf(client, purpose, session === false ? undefined : client.session?.handle) };
  }
}

// Below 0, the priority of the other arguments: a refused body or id answers before a missing session.
const AFTER_INPUT = -10;

interface RequiredSession {
  readonly state: 'active' | 'pending' | 'any';
  readonly identity?: 'user';
}

/** Resolves to the Session the parameter asks for, or refuses the request: `@ActiveSession()`, `@PendingSession()`, `@CurrentSession()`. */
export class AuthnRequiredSessionArg extends RouteArgs {
  public Priority = AFTER_INPUT;

  public async extract(callData: IRouteCall, _args: unknown[], param: IRouteParameter, req: Request): Promise<IRouteArgsResult> {
    const session = req.storage.AuthnSession;
    const { state, identity } = param.Options as RequiredSession;
    if (state === 'active') return { CallData: callData, Args: activeSession(session, identity) };
    return { CallData: callData, Args: state === 'pending' ? pendingSession(session) : currentSession(session) };
  }
}

/** Resolves to the authenticated Principal of the request, or refuses it with 401. */
export class AuthnPrincipalArg extends RouteArgs {
  public Priority = AFTER_INPUT;

  public async extract(callData: IRouteCall, _args: unknown[], _param: IRouteParameter, req: Request): Promise<IRouteArgsResult> {
    return { CallData: callData, Args: authenticatedPrincipal(clientOf(req)) };
  }
}

/** Resolves to the app's origin as the client sees it, or undefined when that is no valid origin: `@AppOrigin()`. */
export class AuthnAppOriginArg extends RouteArgs {
  @Config('authn.http.publicOrigin')
  protected PublicOrigin: string | null | undefined;

  public async extract(callData: IRouteCall, _args: unknown[], _param: IRouteParameter, req: Request): Promise<IRouteArgsResult> {
    return { CallData: callData, Args: parseOrigin(this.PublicOrigin ?? requestOrigin(req, requestProxyTrust(req))) };
  }
}

interface InlinePassword {
  readonly reauthPassword?: unknown;
  readonly password?: unknown;
}

interface CredentialsOptions {
  readonly field: keyof InlinePassword;
  /** False: for a service that verifies the credentials itself, so one request costs one attempt. */
  readonly verify: boolean;
}

/**
 * Resolves to the Credentials of the inline password, or refuses the request: `@FreshCredentials()`, `@ReauthCredentials()`. The
 * password comes from the body DTO and the context from `@RequestContext()` of the same action: one request has one time.
 */
export class AuthnReauthCredentialsArg extends RouteArgs {
  // After every other argument: no session, and no body or id that its schema refuses, costs a password attempt.
  public Priority = AFTER_INPUT - 10;

  @Autoinject(Container)
  protected Container!: IContainer;

  public async extract(callData: IRouteCall, callArgs: unknown[], param: IRouteParameter, req: Request, _res: express.Response, route: IRoute): Promise<IRouteArgsResult> {
    const { field, verify } = param.Options as CredentialsOptions;
    // The body argument took the password off the request.
    const body = callArgs.find((arg): arg is InlinePassword => arg instanceof AuthnInput);
    const password = field === 'password' ? body?.password : body?.reauthPassword;
    const ctx = callArgs.find((_, i) => route.Parameters.get(i)?.Type === AuthnRequestContextArg.name) as AuthnContext;
    const credentials = verify ? await freshAuthOf(this.Container, clientOf(req), ctx, undefined, password) : await reauthOf(this.Container, ctx, currentSession(req.storage.AuthnSession), password);
    return { CallData: callData, Args: credentials ?? undefined };
  }
}

/** Resolves to the AuthnIdentity of req.storage.AuthnPrincipal, or null without a principal (a pending session gives null). */
export function Identity(): ReturnType<typeof Route> {
  return Route(Parameter('AuthnIdentityArg'));
}

/** Resolves to the SessionHandle of req.storage.AuthnSession, pending included (the MFA routes need it), or null. Not authentication: check handle.state. */
export function AuthnSession(): ReturnType<typeof Route> {
  return Route(Parameter('AuthnSessionArg'));
}

/**
 * Resolves to the raw id of the restored session (pending included, so not authentication), or null; an unknown or expired cookie
 * gives null. Reads req.storage.AuthnSession, never the cookie. Never log or return it.
 */
export function SessionId(): ReturnType<typeof Route> {
  return Route(Parameter('AuthnSessionIdArg'));
}

/**
 * Resolves to the value stored under `key` in the restored session's data (SessionIssuer.set), or undefined without a session or key.
 * Pending sessions included, so not authentication.
 */
export function FromSession(key: string): ReturnType<typeof Route> {
  _check_arg(_is_string(_non_empty()))(key, 'key');
  return Route(Parameter('AuthnSessionDataArg', undefined, { key }));
}

/**
 * Resolves to the AuthnClientContext of the request: the ClientIp (never Express's ip, A05), the user agent, the
 * restored session (pending included, so not authentication) and the principal. What a handler needs of the request
 * besides its validated input (D12).
 */
export function ClientContext(): ReturnType<typeof Route> {
  return Route(Parameter('AuthnClientContextArg'));
}

/**
 * Resolves to the AuthnContext a service of authn takes: the ClientIp, the user agent, the time of the request and the
 * handle of its session, pending included. `session: false` leaves the handle out, for a public route whose action is
 * not about the session the caller may hold.
 */
export function RequestContext(purpose: AuthnContext['purpose'], options: { readonly session?: false } = {}): ReturnType<typeof Route> {
  return Route(Parameter('AuthnRequestContextArg', undefined, { purpose, ...options }));
}

const requiredSession = (options: RequiredSession): ReturnType<typeof Route> => Route(Parameter('AuthnRequiredSessionArg', undefined, options));

/**
 * Resolves to the active Session of the request, or answers 403 `session_required`; with `identity: 'user'` also for the
 * session of anything but a user. Who may call the route is for its policies.
 */
export function ActiveSession(options: { readonly identity?: 'user' } = {}): ReturnType<typeof Route> {
  return requiredSession({ state: 'active', ...options });
}

/** Resolves to the Session that waits for its second factor: 401 without one, 403 `mfa_not_pending` for an active one. */
export function PendingSession(): ReturnType<typeof Route> {
  return requiredSession({ state: 'pending' });
}

/** Resolves to the Session of the request, pending or active, or answers 401: not authentication. */
export function CurrentSession(): ReturnType<typeof Route> {
  return requiredSession({ state: 'any' });
}

/**
 * Resolves to the authenticated Principal of the request, or answers 401. Not `@CurrentPrincipal()` of authz-http, which
 * gives the principal that authz decides on, UNATTENDED without a caller.
 */
export function AuthnPrincipal(): ReturnType<typeof Route> {
  return Route(Parameter('AuthnPrincipalArg'));
}

/**
 * Resolves to the app's origin as the client sees it: `authn.http.publicOrigin`, else the one of the request, its
 * forwarded headers only through a trusted proxy. undefined when that is no valid origin.
 */
export function AppOrigin(): ReturnType<typeof Route> {
  return Route(Parameter('AuthnAppOriginArg'));
}

// The body of a thrown authnFailed() carries a stack outside production.
const reauthFailed = OnError(AuthenticationFailed, (err) => (isAuthnFailed(err) ? authnFailureResponse() : undefined), { stages: ['arguments'] });

const reauthCredentials =
  (options: CredentialsOptions): ReturnType<typeof Route> =>
  (target, propertyKey, index) => {
    Route(Parameter('AuthnReauthCredentialsArg', undefined, options))(target, propertyKey, index);
    reauthFailed(target, propertyKey);
  };

/**
 * Refuses the request as the FreshAuth policy does, unless the login is recent or the password in `field` of the body DTO
 * re-authenticates the session; resolves to the verified credentials, or undefined for a recent login. An argument and not
 * the policy, so the password is verified only after every policy and every other argument passed.
 */
export function FreshCredentials(field: CredentialsOptions['field'] = 'reauthPassword'): ReturnType<typeof Route> {
  return reauthCredentials({ field, verify: true });
}

/**
 * Resolves to the credentials of the body's `reauthPassword`, not verified, for a service that asks for a recent login itself;
 * undefined without one or for a pending session. A password that can never verify gets the login failure answer.
 */
export function ReauthCredentials(): ReturnType<typeof Route> {
  return reauthCredentials({ field: 'reauthPassword', verify: false });
}
