import { Autoinject, Injectable } from '@spinajs/di';
import { Parameter, Route, RouteArgs, parseCookieHeader } from '@spinajs/http';
import type { IRouteArgsResult, IRouteCall, IRouteParameter, Request } from '@spinajs/http';

import { flowCookieName } from './flow/cookie.js';
import { isNavigation } from './login.js';
import type { OidcRequest } from './login.js';
import { OidcProviders } from './providers.js';

/** Route arg of {@link FlowRequest}. DI keys route args by class name, hence the Oidc prefix. */
@Injectable()
export class OidcRequestArg extends RouteArgs {
  @Autoinject(OidcProviders)
  protected Providers: OidcProviders;

  public async extract(callData: IRouteCall, _args: unknown[], _param: IRouteParameter, req: Request): Promise<IRouteArgsResult> {
    const cookieName = flowCookieName(this.Providers.env);
    const fetchSite = req.get('sec-fetch-site');
    const request: OidcRequest = {
      ...this.Providers.originsOf(req),
      cookies: { [cookieName]: parseCookieHeader(req.headers.cookie)[cookieName] },
      navigation: isNavigation(req.get('sec-fetch-mode'), req.get('accept')),
      ctx: { now: new Date(), purpose: 'login', ip: req.storage.ClientIp, userAgent: req.get('user-agent') },
      session: req.storage.AuthnSession?.handle ?? null,
      ...(fetchSite ? { fetchSite } : {}),
    };
    return { CallData: callData, Args: request };
  }
}

/** The request as {@link OidcLogin} takes it: origin, flow cookie, navigation, client and restored session. */
export function FlowRequest(): ReturnType<typeof Route> {
  return Route(Parameter('OidcRequestArg'));
}
