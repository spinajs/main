import { Autoinject } from '@spinajs/di';
import '@spinajs/authn-http/register-schema';
import { IdentityLinkStore, NonceStore, SessionIssuer } from '@spinajs/authn/contracts';
import { ClientContext } from '@spinajs/authn-http';
import type { AuthnClientContext } from '@spinajs/authn-http';
import { BaseController, BasePath, Body, Consumes, CsrfExempt, Del, Get, OnError, Param, Post, RateLimit, UnsupportedMediaTypeException } from '@spinajs/http';
import type { ErrorContext, Request } from '@spinajs/http';
import { InvalidArgument } from '@spinajs/exceptions';
import { Log, Logger } from '@spinajs/log';
import { Hooks } from '@spinajs/hooks';
import { ValidationFailed } from '@spinajs/validation';

import { OidcLogin, isNavigation } from '../login.js';
import { OidcRateLimit, OidcSessionRateLimit } from '../rate-limits.js';
import { OidcResponse } from '../oidc-response.js';
import { OIDC_LOGOUT_INVALID, OidcBackchannelLogout } from '../token/logout-token.js';
import type { OidcRequest } from '../login.js';
import { OidcProviders } from '../providers.js';
import { BackchannelForm, OIDC_ROUTE_PREFIX, OidcBeginQuery, OidcCallbackQueryDto, OidcUnlinkQuery, oidcProviderParam } from '../dto.js';
import { FlowRequest, QueryObject } from '../args.js';
// Registers the RP-initiated logout extension and the oidc:<name> strategies: the controller scan imports this file, and an app may never import the package entry.
import '../logout-extension.js';
import '../bootstrap.js';

export { OidcResponse };

const PROVIDER = oidcProviderParam;

/**
 * Input that fails validation answers as the login's failure does (303 to the failure page for a navigation, 401
 * otherwise, flow cookie cleared), not with the validator's 400.
 */
const refuseInput = (_err: Error, ctx: ErrorContext) => (ctx.controller as OidcController).refuseInput(ctx.req);

const refuseLogout = () => new OidcResponse(OIDC_LOGOUT_INVALID);

/**
 * `GET /auth/oidc/:provider`, `GET /auth/oidc/:provider/callback`, the link routes `POST` / `DELETE
 * /auth/oidc/:provider/link`, and `POST /auth/oidc/:provider/backchannel-logout`, which the IdP calls
 * server to server, so it is `@CsrfExempt()`. The logic lives in OidcLogin; this maps express to it.
 */
@BasePath(OIDC_ROUTE_PREFIX)
@OnError([ValidationFailed, InvalidArgument], refuseInput, { stages: ['arguments'] })
export class OidcController extends BaseController {
  @Logger('authn-oidc')
  protected Log: Log;

  protected logout: OidcBackchannelLogout | undefined;

  @Autoinject(OidcLogin)
  protected Login: OidcLogin;

  @Autoinject(OidcProviders)
  protected Providers: OidcProviders;

  @Autoinject(SessionIssuer)
  protected Sessions: SessionIssuer;

  @Autoinject(IdentityLinkStore, { optional: true })
  protected Links: IdentityLinkStore | undefined;

  @Autoinject(NonceStore)
  protected Nonces: NonceStore;

  @Autoinject(Hooks)
  protected Hooks: Hooks;

  @Get(':provider')
  @OidcRateLimit('begin')
  public async begin(@Param(PROVIDER) provider: string, @QueryObject() query: OidcBeginQuery, @FlowRequest() request: OidcRequest) {
    return new OidcResponse(await this.Login.begin(provider, query, request));
  }

  @Get(':provider/callback')
  @OidcRateLimit('callback')
  public async callback(@Param(PROVIDER) provider: string, @QueryObject() query: OidcCallbackQueryDto, @FlowRequest({ flowCookie: true }) request: OidcRequest) {
    return new OidcResponse(await this.Login.callback(provider, query, request));
  }

  @Post(':provider/link')
  @OidcSessionRateLimit('link')
  public async beginLink(@Param(PROVIDER) provider: string, @FlowRequest() request: OidcRequest) {
    return new OidcResponse(await this.Login.beginLink(provider, request));
  }

  @Del(':provider/link')
  @OidcSessionRateLimit('link')
  public async unlink(@Param(PROVIDER) provider: string, @QueryObject() query: OidcUnlinkQuery, @FlowRequest() request: OidcRequest) {
    return new OidcResponse(await this.Login.unlink(provider, query, request));
  }

  @CsrfExempt()
  // A refused logout token leaves alive a session that should end, and IdPs rarely retry: never limited, not even by a global floor.
  @RateLimit({ config: false })
  @Consumes('application/x-www-form-urlencoded')
  @OnError([ValidationFailed, InvalidArgument], refuseLogout, { stages: ['arguments'] })
  @OnError(UnsupportedMediaTypeException, refuseLogout, { stages: ['middleware'] })
  @Post(':provider/backchannel-logout')
  public async backchannelLogout(@Param(PROVIDER) provider: string, @Body() form: BackchannelForm, @ClientContext() client: AuthnClientContext): Promise<OidcResponse> {
    this.logout ??= new OidcBackchannelLogout({
      strategies: this.Providers.strategies(),
      sessions: this.Sessions,
      links: this.Links ?? null,
      nonces: this.Nonces,
      log: { warn: (...args: unknown[]) => this.Log?.warn(...(args as Parameters<Log['warn']>)) },
      hooks: this.Hooks,
    });
    const now = new Date();
    return new OidcResponse(await this.logout.receive(provider, form, now, { now, purpose: 'request', ip: client.ip, userAgent: client.userAgent }));
  }

  /** Re-authenticates the current session at the provider; the callback refreshes its authenticatedAt (FreshAuth). */
  @Get(':provider/reauth')
  @OidcSessionRateLimit('reauth')
  public async reauth(@Param(PROVIDER) provider: string, @QueryObject() query: OidcBeginQuery, @FlowRequest() request: OidcRequest) {
    return new OidcResponse(await this.Login.beginReauth(provider, query, request));
  }

  /** The answer to input that failed validation; public for the class-level `@OnError`. */
  public refuseInput(req: Request): OidcResponse {
    return new OidcResponse(this.Login.failure({ navigation: isNavigation(req.get('sec-fetch-mode'), req.get('accept')) }));
  }
}
