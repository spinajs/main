import { timingSafeEqual } from 'node:crypto';
import { _is_string, _max_length, _non_empty, _try_check_arg, asciiLower } from '@spinajs/util';
import { AuthenticationFailed } from '@spinajs/exceptions';
import { isTenantId } from '@spinajs/authn/contracts';

import type { OidcExternalSubject, OidcTenantIssuer } from './contracts.js';
import type { OidcProviderOptions } from './options/options.js';
import { OidcDiscovery } from './discovery.js';
import type { OidcHttpClient } from './http/client.js';
import { OidcJwks } from './jwks.js';
import { flowIsLive, flowSecrets, newFlow, stateClaim } from './flow/cookie.js';
import type { OidcFlow, OidcFlowMode } from './flow/cookie.js';
import { authorizationUrl } from './flow/authorize.js';
import type { AuthorizationRequest } from './flow/authorize.js';
import { exchangeCode } from './token/exchange.js';
import { CapturedTokenSet } from './token/captured.js';
import { validateIdToken } from './token/id-token.js';
import { fetchUserinfo } from './token/userinfo.js';
import { hasRequiredClaims, mapClaims, rawClaims } from './claims.js';
import { entraAdminConsentEndpoint, entraTenantEndpoint } from './entra.js';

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

/**
 * Filled by `complete`: the validated ID token when the provider keeps it for logout, and the token set of a provider
 * with an `access` block (never for an admin consent proof).
 */
export interface OidcTokenCapture {
  idToken?: string;
  tokens?: CapturedTokenSet;
}

export interface OidcCallbackQuery {
  readonly code?: string;
  readonly state?: string;
  readonly iss?: string;
  readonly error?: string;
}

/** The answer of Microsoft's admin consent endpoint (leg 1), plus the members of a code callback (leg 2). */
export interface OidcAdminConsentQuery extends OidcCallbackQuery {
  readonly admin_consent?: string;
  readonly tenant?: string;
}

const PROOF_SCOPES: readonly string[] = Object.freeze(['openid', 'profile']);

function missingForProof(tenantIssuer: OidcTenantIssuer | null, tenant: string | undefined, sessionHash: string | undefined): string | null {
  if (tenantIssuer === null) return 'a multi-tenant provider';
  if (!isTenantId(tenant)) return 'a tenant id';
  return sessionHash === undefined ? 'the session binding' : null;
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

  /** A new flow and the authorization request URL for it; an admin consent proof ignores `extraScopes` and `consent`. */
  public async begin(input: { redirectUri: string; returnTo?: unknown; mode: OidcFlowMode; sessionHash?: string; tenant?: string; extraScopes?: readonly string[]; consent?: boolean; now: Date }): Promise<{ flow: OidcFlow; location: string }> {
    // Only an ID token's auth_time shows the provider authenticated the user again.
    if (input.mode === 'reauth' && !this.options.idToken) throw new AuthenticationFailed('authn-oidc: a re-authentication needs an ID token');
    if (input.mode === 'admin-consent') throw new AuthenticationFailed('authn-oidc: an admin consent starts with beginAdminConsent');
    const proof = input.mode === 'admin-consent-proof';
    const tenant = proof ? input.tenant : undefined;
    const missing = proof ? missingForProof(this.options.tenantIssuer, tenant, input.sessionHash) : null;
    if (missing !== null) throw new AuthenticationFailed(`authn-oidc: an admin consent proof needs ${missing}`);
    const endpoints = await this.endpoints(input.now);
    const flow = newFlow({
      provider: this.name,
      // A proof returns to the admin consent callback, never to the login callback the provider's redirectUri names.
      redirectUri: proof ? input.redirectUri : (this.options.redirectUri ?? input.redirectUri),
      returnTo: input.returnTo,
      mode: input.mode,
      sessionHash: input.sessionHash,
      ...(tenant !== undefined ? { tenant } : {}),
      now: input.now,
    });
    const location = authorizationUrl({
      endpoint: tenant !== undefined ? entraTenantEndpoint(endpoints.authorization, tenant) : endpoints.authorization,
      clientId: this.options.clientId,
      redirectUri: flow.u,
      ...this.askedFor(proof, input),
      secrets: flowSecrets(flow),
      nonce: this.options.idToken,
      extra: proof ? {} : this.options.authorizationParams,
      reauth: input.mode === 'reauth',
    });
    return { flow, location };
  }

  /** The scopes, offline access and consent a flow asks for; a proof asks for openid profile only. */
  protected askedFor(proof: boolean, input: { extraScopes?: readonly string[]; consent?: boolean }): Pick<AuthorizationRequest, 'scopes' | 'offline' | 'consent'> {
    if (proof) return { scopes: PROOF_SCOPES };
    const scopes = input.extraScopes ? [...new Set([...this.options.scopes, ...input.extraScopes])] : this.options.scopes;
    return { scopes, offline: this.options.access?.offline, consent: input.consent };
  }

  /** Leg 1 of a directory admin consent: Microsoft's v2 adminconsent request for the flow bound to `sessionHash`. */
  public async beginAdminConsent(input: { redirectUri: string; returnTo?: unknown; sessionHash: string; scopes: readonly string[]; now: Date }): Promise<{ flow: OidcFlow; location: string }> {
    if (this.options.tenantIssuer === null) throw new AuthenticationFailed('authn-oidc: admin consent needs a multi-tenant provider');
    const endpoints = await this.endpoints(input.now);
    const flow = newFlow({ provider: this.name, redirectUri: input.redirectUri, returnTo: input.returnTo, mode: 'admin-consent', sessionHash: input.sessionHash, now: input.now });
    const url = new URL(entraAdminConsentEndpoint(endpoints.authorization));
    url.searchParams.set('client_id', this.options.clientId);
    url.searchParams.set('scope', input.scopes.join(' '));
    url.searchParams.set('redirect_uri', flow.u);
    url.searchParams.set('state', flowSecrets(flow).state);
    return { flow, location: url.toString() };
  }

  /**
   * Leg 1's answer: the claimed tenant, lower-cased. Microsoft warns the tenant parameter can be forged, so it only names
   * where leg 2 signs in; it proves nothing. Throws on every failure; the state is claimed once.
   */
  public async adminConsentAnswer(flow: OidcFlow, query: OidcAdminConsentQuery, now: Date): Promise<string> {
    const refuse: (reason: string) => never = this.refuser('admin consent');
    const tenantIssuer = this.options.tenantIssuer;
    if (tenantIssuer === null) refuse('needs a multi-tenant provider');
    if (flow.m !== 'admin-consent') refuse('not an admin consent flow');
    await this.claimFlow(flow, query, now, refuse);
    if (query.error !== undefined) refuse('the provider answered an error');
    if (query.admin_consent !== 'True') refuse('consent not granted');
    const tenant = typeof query.tenant === 'string' ? asciiLower(query.tenant) : '';
    if (!isTenantId(tenant) || tenantIssuer.refused.includes(tenant)) refuse('tenant');
    return tenant;
  }

  protected refuser(what: string): (reason: string) => never {
    return (reason) => {
      throw new AuthenticationFailed(`authn-oidc: ${what} refused: ${reason}`);
    };
  }

  /** The flow is this provider's and live, the state matches, and it is claimed once before any network call. */
  protected async claimFlow(flow: OidcFlow, query: OidcCallbackQuery, now: Date, refuse: (reason: string) => never): Promise<void> {
    if (flow.p !== this.name) refuse('the flow belongs to another provider');
    if (!flowIsLive(flow, now)) refuse('the flow expired');
    const state = flowSecrets(flow).state;
    if (typeof query.state !== 'string' || !sameText(query.state, state)) refuse('state');
    const claim = stateClaim(flow, state);
    if (!(await this.states.claim(claim.key, claim.expiresAt, now))) refuse('state already used');
  }

  /**
   * The callback (D1, D2, D10–D13): the flow must be this provider's, live, and match the state; the state is claimed
   * once before any network call; then RFC 9207 iss, the code exchange, the ID token (auth_time no earlier than the
   * start of a reauth flow), userinfo and the mapping. Throws on every failure.
   */
  public async complete(flow: OidcFlow, query: OidcCallbackQuery, now: Date, capture?: OidcTokenCapture): Promise<OidcExternalSubject> {
    const refuse: (reason: string) => never = this.refuser('callback');
    if (flow.m === 'admin-consent') refuse('an admin consent answer carries no code');
    const consented = flow.m === 'admin-consent-proof' ? (flow.x ?? refuse('the proof names no tenant')) : undefined;
    await this.claimFlow(flow, query, now, refuse);
    const secrets = flowSecrets(flow);
    if (query.error !== undefined) refuse('the provider answered an error');
    const [codeOk] = _try_check_arg(_is_string(_non_empty(), _max_length(MAX_CODE_LENGTH)))(query.code, 'query.code');
    if (!codeOk) refuse('code');

    const endpoints = await this.endpoints(now);
    const issuer = this.options.issuer;
    const tenantIssuer = this.options.tenantIssuer;
    if (query.iss !== undefined && tenantIssuer === null && (issuer === null || query.iss !== issuer)) refuse('iss');
    if (query.iss === undefined && endpoints.issParameter) refuse('iss missing');

    const tokens = await exchangeCode(this.http, {
      endpoint: consented !== undefined ? entraTenantEndpoint(endpoints.token, consented) : endpoints.token,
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
    if (consented !== undefined && (idClaims === null || idClaims.tid !== consented)) refuse('the tenant is not the consented one');

    const wantsUserinfo = this.options.userinfo === true || (this.options.userinfo === 'auto' && endpoints.userinfo !== undefined);
    let userinfo: Readonly<Record<string, unknown>> | null = null;
    if (wantsUserinfo) {
      if (endpoints.userinfo === undefined) refuse('no userinfo endpoint');
      userinfo = await fetchUserinfo(this.http, endpoints.userinfo, tokens.accessToken);
      if (idClaims !== null && userinfo.sub !== idClaims.sub) refuse('userinfo sub');
    }

    const raw = rawClaims(idClaims, userinfo);
    if (!hasRequiredClaims(raw, this.options.requiredClaims)) refuse('required claims');
    this.keepIdToken(capture, tokens.idToken);
    const external = mapClaims(this.options.strategy, this.options.claims, raw, [idClaims, userinfo].filter((x): x is Readonly<Record<string, unknown>> => x !== null), this.options.subjectScope);
    // A proof only shows an administrator's role; its token set is an admin's, not the app user's.
    if (capture && this.options.access !== null && flow.m !== 'admin-consent-proof') capture.tokens = new CapturedTokenSet(tokens, external.subject);
    return external;
  }

  protected keepIdToken(capture: OidcTokenCapture | undefined, idToken: string | undefined): void {
    if (capture && idToken !== undefined && this.options.logout.storeIdToken) capture.idToken = idToken;
  }
}
