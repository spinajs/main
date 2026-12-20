import { timingSafeEqual } from 'node:crypto';
import { _is_string, _max_length, _non_empty, _try_check_arg } from '@spinajs/util';
import { AuthenticationFailed } from '@spinajs/exceptions';

import type { OidcExternalSubject } from './contracts.js';
import type { OidcProviderOptions } from './options/options.js';
import { OidcDiscovery } from './discovery.js';
import type { OidcHttpClient } from './http/client.js';
import { OidcJwks } from './jwks.js';
import { flowIsLive, flowSecrets, newFlow, stateClaim } from './flow/cookie.js';
import type { OidcFlow, OidcFlowMode } from './flow/cookie.js';
import { authorizationUrl } from './flow/authorize.js';
import { exchangeCode } from './token/exchange.js';
import { validateIdToken } from './token/id-token.js';
import { fetchUserinfo } from './token/userinfo.js';
import { hasRequiredClaims, mapClaims, rawClaims } from './claims.js';

/** The single-use store the provider claims states in; NonceStore of @spinajs/authn fits. */
export interface OidcStateStore {
  claim(key: string, expiresAt: Date, now: Date): Promise<boolean>;
}

export interface OidcEndpointSet {
  readonly authorization: string;
  readonly token: string;
  readonly userinfo?: string;
  /** RFC 9207 advertised: the callback must carry iss. */
  readonly issParameter: boolean;
}

/** Filled by `complete` with the validated ID token when the provider keeps it for logout. */
export interface OidcTokenCapture {
  idToken?: string;
}

export interface OidcCallbackQuery {
  readonly code?: string;
  readonly state?: string;
  readonly iss?: string;
  readonly error?: string;
}

const MAX_CODE_LENGTH = 4096;

const sameText = (a: string, b: string): boolean => {
  const x = Buffer.from(a, 'utf8');
  const y = Buffer.from(b, 'utf8');
  return x.length === y.length && timingSafeEqual(x, y);
};

/**
 * One configured provider at run time. It keeps one discovery and one JWKS cache for the life of the process, so their
 * refresh limits hold; build it once per provider.
 */
export class OidcProvider {
  public readonly discovery: OidcDiscovery | null;
  public readonly jwks: OidcJwks | null;

  constructor(
    public readonly options: OidcProviderOptions,
    protected readonly http: OidcHttpClient,
    protected readonly states: OidcStateStore,
    relaxed: boolean,
  ) {
    const issuer = options.issuer;
    this.discovery = issuer === null ? null : new OidcDiscovery(issuer, http, relaxed, options.discovery ?? issuer);
    const discovery = this.discovery;
    this.jwks = discovery === null ? null : new OidcJwks((now) => discovery.metadata(now).then((d) => d.jwks_uri), http, relaxed);
  }

  public get name(): string {
    return this.options.name;
  }

  public async endpoints(now: Date): Promise<OidcEndpointSet> {
    if (this.discovery === null) {
      const e = this.options.endpoints!;
      return { authorization: e.authorization, token: e.token, userinfo: e.userinfo, issParameter: false };
    }
    const d = await this.discovery.metadata(now.getTime());
    return {
      authorization: d.authorization_endpoint,
      token: d.token_endpoint,
      ...(d.userinfo_endpoint !== undefined ? { userinfo: d.userinfo_endpoint } : {}),
      issParameter: d.authorization_response_iss_parameter_supported,
    };
  }

  /** A new flow and the authorization request URL for it. */
  public async begin(input: { redirectUri: string; returnTo?: unknown; mode: OidcFlowMode; sessionHash?: string; now: Date }): Promise<{ flow: OidcFlow; location: string }> {
    // Only an ID token's auth_time shows the provider authenticated the user again.
    if (input.mode === 'reauth' && !this.options.idToken) throw new AuthenticationFailed('authn-oidc: a re-authentication needs an ID token');
    const endpoints = await this.endpoints(input.now);
    const flow = newFlow({ provider: this.name, redirectUri: this.options.redirectUri ?? input.redirectUri, returnTo: input.returnTo, mode: input.mode, sessionHash: input.sessionHash, now: input.now });
    const location = authorizationUrl({
      endpoint: endpoints.authorization,
      clientId: this.options.clientId,
      redirectUri: flow.u,
      scopes: this.options.scopes,
      secrets: flowSecrets(flow),
      nonce: this.options.idToken,
      extra: this.options.authorizationParams,
      reauth: input.mode === 'reauth',
    });
    return { flow, location };
  }

  /**
   * The callback (D1, D2, D10–D13): the flow must be this provider's, live, and match the state; the state is claimed
   * once before any network call; then RFC 9207 iss, the code exchange, the ID token (auth_time no earlier than the
   * start of a reauth flow), userinfo and the mapping. Throws on every failure.
   */
  public async complete(flow: OidcFlow, query: OidcCallbackQuery, now: Date, capture?: OidcTokenCapture): Promise<OidcExternalSubject> {
    const refuse = (what: string): never => {
      throw new AuthenticationFailed(`authn-oidc: callback refused: ${what}`);
    };
    if (flow.p !== this.name) refuse('the flow belongs to another provider');
    if (!flowIsLive(flow, now)) refuse('the flow expired');
    const secrets = flowSecrets(flow);
    if (typeof query.state !== 'string' || !sameText(query.state, secrets.state)) refuse('state');
    const claim = stateClaim(flow, secrets.state);
    if (!(await this.states.claim(claim.key, claim.expiresAt, now))) refuse('state already used');
    if (query.error !== undefined) refuse('the provider answered an error');
    const [codeOk] = _try_check_arg(_is_string(_non_empty(), _max_length(MAX_CODE_LENGTH)))(query.code, 'query.code');
    if (!codeOk) refuse('code');

    const endpoints = await this.endpoints(now);
    const issuer = this.options.issuer;
    const tenantIssuer = this.options.tenantIssuer;
    if (query.iss !== undefined && tenantIssuer === null && (issuer === null || query.iss !== issuer)) refuse('iss');
    if (query.iss === undefined && endpoints.issParameter) refuse('iss missing');

    const tokens = await exchangeCode(this.http, {
      endpoint: endpoints.token,
      clientId: this.options.clientId,
      clientSecret: this.options.clientSecret.secret,
      auth: this.options.tokenEndpointAuth,
      code: query.code!,
      redirectUri: flow.u,
      codeVerifier: secrets.codeVerifier,
      idToken: this.options.idToken,
    });

    const idClaims =
      tokens.idToken === undefined
        ? null
        : await validateIdToken(tokens.idToken, this.jwks!, {
            issuer: issuer!,
            issuerAliases: this.options.issuerAliases,
            issuerTenant: this.options.issuerTenant,
            tenantIssuer,
            clientId: this.options.clientId,
            algorithms: this.options.algorithms,
            clockSkewSeconds: this.options.clockSkewSeconds,
            nonce: secrets.nonce,
            accessToken: tokens.accessToken,
            now,
            ...(flow.m === 'reauth' ? { authenticatedSince: flow.t } : {}),
          });
    if (flow.m === 'reauth' && idClaims === null) refuse('a re-authentication needs an ID token');
    // A multi-tenant RFC 9207 iss names the tenant, which only the validated ID token vouches for.
    if (tenantIssuer !== null && query.iss !== undefined && (idClaims === null || query.iss !== idClaims.iss)) refuse('iss');

    const wantsUserinfo = this.options.userinfo === true || (this.options.userinfo === 'auto' && endpoints.userinfo !== undefined);
    let userinfo: Readonly<Record<string, unknown>> | null = null;
    if (wantsUserinfo) {
      if (endpoints.userinfo === undefined) refuse('no userinfo endpoint');
      userinfo = await fetchUserinfo(this.http, endpoints.userinfo!, tokens.accessToken);
      if (idClaims !== null && userinfo.sub !== idClaims.sub) refuse('userinfo sub');
    }

    const raw = rawClaims(idClaims, userinfo);
    if (!hasRequiredClaims(raw, this.options.requiredClaims)) refuse('required claims');
    this.keepIdToken(capture, tokens.idToken);
    return mapClaims(this.options.strategy, this.options.claims, raw, [idClaims, userinfo].filter((x): x is Readonly<Record<string, unknown>> => x !== null), this.options.subjectScope);
  }

  protected keepIdToken(capture: OidcTokenCapture | undefined, idToken: string | undefined): void {
    if (capture && idToken !== undefined && this.options.logout.storeIdToken) capture.idToken = idToken;
  }
}
