import { publicOriginOf } from '@spinajs/authn-http';
import type { AuthnContext } from '@spinajs/authn/contracts';
import { Config } from '@spinajs/configuration';
import { isDevOrTestEnv } from '@spinajs/configuration-common';
import { Autoinject, Injectable } from '@spinajs/di';
import { InvalidArgument } from '@spinajs/exceptions';
import { Parameter, Route, RouteArgs, parseCookieHeader, parseOrigin, requestOrigin, requestProxyTrust } from '@spinajs/http';
import type { IRoute, IRouteArgsResult, IRouteCall, IRouteParameter, Request } from '@spinajs/http';
import { Log, Logger } from '@spinajs/log';
import type * as express from 'express';

import { oidcHeader } from './dto.js';
import { flowCookieName } from './flow/cookie.js';
import { isNavigation } from './login.js';
import type { OidcRequest } from './login.js';
import { OIDC_ORIGIN_HEADER_MAX } from './origin.js';
import { OidcProviders } from './providers.js';

const HEADER = oidcHeader();
const HOST = oidcHeader(OIDC_ORIGIN_HEADER_MAX);
const FORM = 'application/x-www-form-urlencoded';

/** The headers each flow route reads, with their length limits. */
const FLOW_HEADERS: Readonly<Record<string, object>> = { 'user-agent': HEADER, host: HOST, 'x-forwarded-proto': HOST, 'x-forwarded-host': HOST, 'sec-fetch-mode': HEADER, 'sec-fetch-site': HEADER, accept: HEADER };

export interface FlowRequestOptions {
  /** The route reads the flow cookie. */
  readonly flowCookie?: boolean;
}

/** The context of a client, as the log-in, the audit and the hooks see it. */
export function clientContext(ip: string | undefined, userAgent: string | undefined, now: Date, purpose: AuthnContext['purpose']): AuthnContext {
  return { now, purpose, ...(ip ? { ip } : {}), ...(userAgent ? { userAgent } : {}) };
}

// DI keys route args by class name, so these carry an Oidc prefix.

/** Route arg of {@link FlowRequest}. */
@Injectable()
export class OidcRequestArg extends RouteArgs {
  @Logger('authn-oidc')
  protected Log: Log;

  @Config('authn.http.publicOrigin')
  protected PublicOrigin: string | null | undefined;

  @Autoinject(OidcProviders)
  protected Providers: OidcProviders;

  protected warnedHttpOrigin = false;

  public async extract(callData: IRouteCall, _args: unknown[], param: IRouteParameter<FlowRequestOptions>, req: Request, _res: express.Response, route: IRoute): Promise<IRouteArgsResult> {
    const flowCookie = param.Options?.flowCookie === true;
    const headers: Record<string, string | undefined> = {};
    for (const [name, schema] of Object.entries(flowCookie ? { ...FLOW_HEADERS, cookie: HEADER } : FLOW_HEADERS)) {
      headers[name] = (await this.tryHydrateParam(req.headers[name], { ...param, Name: name, RuntimeType: String, Schema: schema }, route)) as string | undefined;
    }

    const ownOrigin = parseOrigin(requestOrigin({ headers, socket: req.socket }, requestProxyTrust(req)));
    const cookieName = flowCookieName(this.Providers.env);
    const fetchSite = headers['sec-fetch-site'];
    const request: OidcRequest = {
      origin: this.originOf(ownOrigin),
      ownOrigin,
      cookies: flowCookie ? { [cookieName]: parseCookieHeader(headers.cookie)[cookieName] } : {},
      query: {},
      navigation: isNavigation(headers['sec-fetch-mode'], headers.accept),
      ctx: clientContext(req.storage.ClientIp, headers['user-agent'], new Date(), 'login'),
      session: req.storage.AuthnSession?.handle ?? null,
      ...(fetchSite ? { fetchSite } : {}),
    };
    return { CallData: callData, Args: request };
  }

  /** `authn.http.publicOrigin` when set; else the request's own origin, undefined when it is no valid origin. */
  protected originOf(ownOrigin: string | undefined): string | undefined {
    const configured = publicOriginOf(this.PublicOrigin);
    const origin = configured ?? ownOrigin;
    if (!this.warnedHttpOrigin && origin?.startsWith('http:') && !isDevOrTestEnv(this.Providers.env)) {
      this.warnedHttpOrigin = true;
      this.Log.warn(
        configured === undefined
          ? 'authn-oidc: the default redirect_uri has an http origin; set authn.http.publicOrigin, or behind a TLS proxy authn.http.trustProxy (or http.trustProxy), or the provider redirectUri'
          : 'authn-oidc: authn.http.publicOrigin is an http origin, and so is the default redirect_uri; set it to the https origin the browser uses',
      );
    }
    return origin;
  }
}

/** The whole query string, built into the parameter's DTO and validated by its schema. */
@Injectable()
export class OidcQueryArg extends RouteArgs {
  public async extract(callData: IRouteCall, _args: unknown[], param: IRouteParameter, req: Request, _res: express.Response, route?: IRoute): Promise<IRouteArgsResult> {
    return { CallData: callData, Args: await this.tryHydrateParam(req.query, param, route!) };
  }
}

/** Route arg of {@link LogoutForm}. */
@Injectable()
export class OidcLogoutFormArg extends RouteArgs {
  public async extract(callData: IRouteCall, _args: unknown[], param: IRouteParameter, req: Request, _res: express.Response, route: IRoute): Promise<IRouteArgsResult> {
    await this.tryHydrateParam(req.headers['content-type'], { ...param, Name: 'content-type', RuntimeType: String, Schema: oidcHeader(256) }, route);
    if (!req.is(FORM)) throw new InvalidArgument('a logout token comes form-encoded only');
    return { CallData: callData, Args: await this.tryHydrateParam(req.body, param, route) };
  }
}

/** The query string as a DTO: `@Query()` reads one key, this one the whole string. */
export function QueryObject(): ReturnType<typeof Route> {
  return Route(Parameter('OidcQueryArg'));
}

/** The request as {@link OidcLogin} takes it: origin, navigation, client and restored session. A route with a query adds its DTO. */
export function FlowRequest(options: FlowRequestOptions = {}): ReturnType<typeof Route> {
  return Route(Parameter('OidcRequestArg', undefined, options));
}

/** The form of a back-channel logout (section 2.5); a body of another content type is refused. */
export function LogoutForm(): ReturnType<typeof Route> {
  return Route(Parameter('OidcLogoutFormArg'));
}
