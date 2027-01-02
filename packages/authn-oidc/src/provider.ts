import { NonceStore } from '@spinajs/authn/contracts';
import { AsyncService, Autoinject, NewInstance } from '@spinajs/di';
import { AuthenticationFailed, UnexpectedServerError } from '@spinajs/exceptions';
import { _is_string, _max_length, _non_empty, _try_check_arg, formUrlEncode } from '@spinajs/util';
import { timingSafeEqualStr } from '@spinajs/util/crypto';

import type { OidcExternalSubject } from './contracts.js';
import type { OidcProviderOptions } from './options/options.js';
import { OidcDiscovery } from './discovery.js';
import { OidcHttpClient } from './http/client.js';
import { OidcJwks } from './jwks.js';
import { flowIsLive, flowSecrets, newFlow, stateClaim } from './flow/cookie.js';
import type { OidcFlow, OidcFlowMode } from './flow/cookie.js';
import { authorizationUrl } from './flow/authorize.js';
import { validateIdToken } from './token/id-token.js';
import { hasRequiredClaims, mapClaims, rawClaims } from './claims.js';
import { isNonEmptyString, isPlainObject } from './support.js';

export interface OidcEndpointSet {
  readonly authorization: string;
  readonly token: string;
  readonly userinfo?: string;
  /** RFC 9207 advertised: the callback must carry iss. */
  readonly issParameter: boolean;
}

/** What a completed callback proved. */
export interface OidcCallbackResult {
  readonly external: OidcExternalSubject;
  /** The validated ID token, when the provider keeps it for logout. */
  readonly idToken?: string;
}

/** What the token endpoint answered. */
export interface OidcTokenSet {
  readonly accessToken: string;
  readonly idToken?: string;
}

export interface OidcCallbackQuery {
  readonly code?: string;
  readonly state?: string;
  readonly iss?: string;
  readonly error?: string;
}

const MAX_CODE_LENGTH = 4096;
const MAX_TOKEN_LENGTH = 16_384;

/**
 * One configured provider at run time. It keeps one discovery and one JWKS cache for the life of the process, so their
 * refresh limits hold: OidcProviders resolves it once per provider.
 */
@NewInstance()
export class OidcProvider extends AsyncService {
  @Autoinject(OidcHttpClient)
  protected Http: OidcHttpClient;

  /** Claims the state of a flow once. */
  @Autoinject(NonceStore)
  protected Nonces: NonceStore;

  /** null for plain OAuth2, as is `jwks`. */
  public discovery: OidcDiscovery | null = null;
  public jwks: OidcJwks | null = null;

  /** @param relaxed - allow http endpoints (development and test) */
  constructor(
    public readonly options: OidcProviderOptions,
    protected readonly relaxed: boolean,
  ) {
    super();
  }

  public async resolve(): Promise<void> {
    if (this.options.issuer !== null) {
      const discovery = new OidcDiscovery(this.options.issuer, this.Http, this.relaxed);
      this.discovery = discovery;
      this.jwks = new OidcJwks((now) => discovery.metadata(now).then((d) => d.jwks_uri), this.Http, this.relaxed);
    }
    await super.resolve();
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
  public async complete(flow: OidcFlow, query: OidcCallbackQuery, now: Date): Promise<OidcCallbackResult> {
    const refuse = (what: string): never => {
      throw new AuthenticationFailed(`authn-oidc: callback refused: ${what}`);
    };
    if (flow.p !== this.name) refuse('the flow belongs to another provider');
    if (!flowIsLive(flow, now)) refuse('the flow expired');
    const secrets = flowSecrets(flow);
    if (typeof query.state !== 'string' || !timingSafeEqualStr(query.state, secrets.state)) refuse('state');
    const claim = stateClaim(flow, secrets.state);
    if (!(await this.Nonces.claim(claim.key, claim.expiresAt, now))) refuse('state already used');
    if (query.error !== undefined) refuse('the provider answered an error');
    const [codeOk] = _try_check_arg(_is_string(_non_empty(), _max_length(MAX_CODE_LENGTH)))(query.code, 'query.code');
    if (!codeOk) refuse('code');

    const endpoints = await this.endpoints(now);
    const issuer = this.options.issuer ?? this.options.endpoints?.issuer;
    if (query.iss !== undefined && query.iss !== issuer) refuse('iss');
    if (query.iss === undefined && endpoints.issParameter) refuse('iss missing');

    const tokens = await this.exchangeCode(endpoints.token, { code: query.code!, redirectUri: flow.u, codeVerifier: secrets.codeVerifier });

    const idClaims =
      tokens.idToken === undefined
        ? null
        : await validateIdToken(tokens.idToken, this.jwks!, {
            issuer: issuer!,
            issuerAliases: this.options.issuerAliases,
            clientId: this.options.clientId,
            algorithms: this.options.algorithms,
            clockSkewSeconds: this.options.clockSkewSeconds,
            nonce: secrets.nonce,
            accessToken: tokens.accessToken,
            now,
            ...(flow.m === 'reauth' ? { authenticatedSince: flow.t } : {}),
          });
    if (flow.m === 'reauth' && idClaims === null) refuse('a re-authentication needs an ID token');

    const wantsUserinfo = this.options.userinfo === true || (this.options.userinfo === 'auto' && endpoints.userinfo !== undefined);
    let userinfo: Readonly<Record<string, unknown>> | null = null;
    if (wantsUserinfo) {
      if (endpoints.userinfo === undefined) refuse('no userinfo endpoint');
      userinfo = await this.fetchUserinfo(endpoints.userinfo!, tokens.accessToken);
      if (idClaims !== null && userinfo.sub !== idClaims.sub) refuse('userinfo sub');
    }

    const raw = rawClaims(idClaims, userinfo);
    if (!hasRequiredClaims(raw, this.options.requiredClaims)) refuse('required claims');
    const external = mapClaims(this.options.strategy, this.options.claims, raw, [idClaims, userinfo].filter((x): x is Readonly<Record<string, unknown>> => x !== null));
    return { external, ...(this.options.logout.storeIdToken && tokens.idToken !== undefined ? { idToken: tokens.idToken } : {}) };
  }

  /** The authorization code grant (RFC 6749 §4.1.3) with the PKCE verifier; throws on any answer but a valid token set. */
  protected async exchangeCode(endpoint: string, grant: { readonly code: string; readonly redirectUri: string; readonly codeVerifier: string }): Promise<OidcTokenSet> {
    const { clientId, clientSecret, tokenEndpointAuth } = this.options;
    const form: Record<string, string> = { grant_type: 'authorization_code', code: grant.code, redirect_uri: grant.redirectUri, code_verifier: grant.codeVerifier };
    const headers: Record<string, string> = {};
    if (tokenEndpointAuth === 'client_secret_post') {
      form.client_id = clientId;
      form.client_secret = clientSecret.secret;
    } else {
      headers.authorization = `Basic ${Buffer.from(`${formUrlEncode(clientId)}:${formUrlEncode(clientSecret.secret)}`, 'utf8').toString('base64')}`;
    }
    const { status, json } = await this.Http.postForm(endpoint, form, headers);
    // RFC 6749 §5.2, and GitHub's own name for it (sent with HTTP 200): the code is at fault, not the provider or the client's settings.
    if (isPlainObject(json) && (json.error === 'invalid_grant' || json.error === 'bad_verification_code')) {
      throw new AuthenticationFailed('authn-oidc: the token endpoint refused the code');
    }
    if (status !== 200 || !isPlainObject(json)) {
      throw new UnexpectedServerError(`authn-oidc: the token endpoint answered HTTP ${status}`);
    }
    const { access_token: accessToken, token_type: tokenType, id_token: idToken } = json;
    if (typeof tokenType !== 'string' || tokenType.toLowerCase() !== 'bearer') {
      throw new UnexpectedServerError('authn-oidc: the token endpoint answered no Bearer token');
    }
    if (!isNonEmptyString(accessToken) || accessToken.length > MAX_TOKEN_LENGTH) {
      throw new UnexpectedServerError('authn-oidc: the token endpoint answered no access token');
    }
    if (!this.options.idToken) {
      return { accessToken };
    }
    if (!isNonEmptyString(idToken) || idToken.length > MAX_TOKEN_LENGTH) {
      throw new UnexpectedServerError('authn-oidc: the token endpoint answered no ID token');
    }
    return { accessToken, idToken };
  }

  /** OIDC Core §5.3 over a Bearer access token; JSON answers only (a signed or encrypted userinfo is refused). */
  protected async fetchUserinfo(endpoint: string, accessToken: string): Promise<Readonly<Record<string, unknown>>> {
    // GitHub's API refuses requests without a User-Agent.
    const { status, json } = await this.Http.getJson(endpoint, { authorization: `Bearer ${accessToken}`, 'user-agent': 'spinajs-authn-oidc' });
    if (status !== 200 || !isPlainObject(json)) {
      throw new UnexpectedServerError(`authn-oidc: the userinfo endpoint answered HTTP ${status} without a JSON object`);
    }
    return Object.freeze({ ...json });
  }
}
