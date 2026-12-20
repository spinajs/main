import type { Log } from '@spinajs/log';
import { InvalidOption } from '@spinajs/exceptions';
import { asciiLower } from '@spinajs/util';

import type { OidcAppPath, OidcAuthorizationParams, OidcClaimPath, OidcClaimsMapping, OidcEndpoints, OidcPresetId, OidcProviderConfig, OidcProviderSource, OidcSecretRef, OidcSigningAlgorithm, OidcStrategyName, OidcTenantIssuer, OidcTokenEndpointAuth } from '../contracts.js';
import { OFFLINE_ACCESS, offlineScopeOf } from '../contracts.js';
import type { OidcOfflineStrategy } from '../contracts.js';
import { entraResourceOf } from '../entra.js';
import { DEFAULT_CLAIMS, ENTRA_CONSUMER_TENANT, ENTRA_ORGANIZATIONS, OIDC_PRESETS, resolveDiscovery, resolveEndpoints, resolveIssuer, resolveIssuerTenant, resolveTenantIssuer } from '../presets.js';
import { checkedUrl, deepFreeze, isRelaxedEnv } from '../support.js';
import { OIDC_APP_PATH_PATTERN } from './schema.js';

/** One configured provider after defaults and presets; deep frozen. */
export interface OidcProviderOptions {
  readonly name: string;
  readonly strategy: OidcStrategyName;
  readonly preset: OidcPresetId | null;
  readonly source: OidcProviderSource;
  /** False for plain OAuth2 (GitHub): no ID token, no discovery. */
  readonly idToken: boolean;
  /** null for plain OAuth2. */
  readonly issuer: string | null;
  readonly issuerAliases: readonly string[];
  /** Where discovery is fetched when not at the issuer (Entra organizations); null: the issuer. */
  readonly discovery: string | null;
  /** A multi-tenant issuer (Entra organizations); null: `issuer` is exact. */
  readonly tenantIssuer: OidcTenantIssuer | null;
  /** The directory tenant the issuer names (single-tenant Entra), lower case; the ID token's tid must equal it. null: no such rule. */
  readonly issuerTenant: string | null;
  /** Fixed endpoints of plain OAuth2; null when discovery finds them. */
  readonly endpoints: OidcEndpoints | null;
  readonly clientId: string;
  readonly clientSecret: OidcSecretRef;
  readonly tokenEndpointAuth: OidcTokenEndpointAuth;
  /** null: the callback route on the request's origin. */
  readonly redirectUri: string | null;
  readonly scopes: readonly string[];
  readonly claims: OidcClaimsMapping;
  /** 'tid': the subject is `<tid>:<claims.subject>` (OidcPreset.subjectScope). */
  readonly subjectScope: 'tid' | null;
  /** The provider signs in users of directory tenants, which OidcIssuerTenants admits (Entra); independent of subjectScope. */
  readonly directoryTenants: boolean;
  readonly algorithms: readonly OidcSigningAlgorithm[];
  readonly clockSkewSeconds: number;
  /** 'auto': fetch when the provider has a userinfo endpoint. */
  readonly userinfo: boolean | 'auto';
  readonly requiredClaims: Readonly<Record<string, string | number | boolean>>;
  readonly authorizationParams: OidcAuthorizationParams;
  readonly linking: { readonly jit: boolean; readonly byVerifiedEmail: boolean };
  readonly logout: { readonly storeIdToken: boolean; readonly postLogoutRedirectUri: string | null };
  /** API scopes beyond login (their tokens are captured for ProviderTokenStore); null: login only. */
  readonly access: OidcAccessOptions | null;
}

export interface OidcAccessOptions {
  /** Asked for at every login, next to the login scopes and the offline scope. */
  readonly scopes: readonly string[];
  /** Asked for later, by a consent of their own; never at login. */
  readonly incrementalScopes: readonly string[];
  readonly offline: OidcOfflineStrategy;
}

export interface OidcOptions {
  readonly providers: ReadonlyMap<string, OidcProviderOptions>;
  readonly redirects: { readonly success: OidcAppPath; readonly failure: OidcAppPath };
}

/** A provider as the schema leaves it: the defaults are filled in. */
export type ConfiguredProvider = OidcProviderConfig & {
  readonly clockSkewSeconds: number;
  readonly algorithms: readonly OidcSigningAlgorithm[];
  readonly requiredClaims: Readonly<Record<string, string | number | boolean>>;
  readonly authorizationParams: Readonly<Record<string, string>>;
  readonly linking: { readonly jit: boolean; readonly byVerifiedEmail: boolean };
};

/** `authn.oidc` as the schema validates and defaults it. */
export interface ConfiguredOidc {
  readonly providers: Readonly<Record<string, ConfiguredProvider>>;
  readonly redirects: { readonly success: OidcAppPath; readonly failure: OidcAppPath };
}

export interface BuildOidcOptionsExtra {
  /** The global authn.linking switches (default off); a provider switch without its global one only earns a warning. */
  readonly linking?: { readonly jit: boolean; readonly byVerifiedEmail: boolean };
  readonly log?: Pick<Log, 'warn'>;
}

const ROOT = 'authn.oidc';
const SOURCE_KEYS = ['preset', 'issuer', 'tenant', 'tenants', 'baseUrl', 'realm', 'domain', 'authorizationServer', 'host'] as const;
/** nOAuth: claims a user or a tenant admin can change, so they never identify an account. */
const MUTABLE_SUBJECT_CLAIMS = new Set(['email', 'upn', 'preferred_username', 'login', 'name']);
const APP_PATH = new RegExp(OIDC_APP_PATH_PATTERN);

/** The secret stays readable, but JSON and util.inspect show it redacted, so a dump of the options never leaks it. */
function redacted(secret: string): OidcSecretRef {
  const ref = { secret };
  const hidden = { secret: '[redacted]' };
  Object.defineProperty(ref, 'toJSON', { value: () => hidden, enumerable: false });
  Object.defineProperty(ref, Symbol.for('nodejs.util.inspect.custom'), { value: () => hidden, enumerable: false });
  return ref;
}

const fail = (message: string): never => {
  throw new InvalidOption(message);
};

const lastSegment = (p: OidcClaimPath): string => (typeof p === 'string' ? p : p[p.length - 1]);

/** Members a JS config file set to undefined count as absent, so they never override a preset or default. */
const defined = <T extends object>(o: T | undefined): Partial<T> => Object.fromEntries(Object.entries(o ?? {}).filter(([, v]) => v !== undefined)) as Partial<T>;

// What the schema cannot judge: the scheme rule depends on the app env, which it cannot read.
function checkUrls(at: string, raw: Record<string, unknown>, relaxed: boolean): void {
  const scheme = relaxed ? 'an http or https URL' : 'an https URL';
  if (raw.issuer !== undefined && !checkedUrl(raw.issuer, { relaxed })) {
    fail(`${at}.issuer must be ${scheme} without credentials, query or fragment`);
  }
  if (raw.baseUrl !== undefined && !checkedUrl(raw.baseUrl, { relaxed })) {
    fail(`${at}.baseUrl must be ${scheme} without credentials, query or fragment`);
  }
  if (raw.redirectUri !== undefined && !checkedUrl(raw.redirectUri, { relaxed, query: true })) {
    fail(`${at}.redirectUri must be an absolute ${relaxed ? 'http or https' : 'https'} URL without credentials or fragment`);
  }
  const postLogout = (raw.logout as { postLogoutRedirectUri?: unknown } | undefined)?.postLogoutRedirectUri;
  if (postLogout !== undefined && !checkedUrl(postLogout, { relaxed, query: true })) {
    fail(`${at}.logout.postLogoutRedirectUri must be an absolute ${relaxed ? 'http or https' : 'https'} URL without credentials or fragment`);
  }
}

// The options are deep-frozen in place, so an array is copied to leave the configuration's own tree as it was.
const copied = (v: unknown): unknown => (Array.isArray(v) ? [...v] : v);

function sourceOf(raw: Record<string, unknown>): OidcProviderSource {
  return Object.fromEntries(SOURCE_KEYS.filter((k) => raw[k] !== undefined).map((k) => [k, copied(raw[k])])) as unknown as OidcProviderSource;
}

function buildProvider(name: string, provider: ConfiguredProvider, env: string | undefined, extra: BuildOidcOptionsExtra): OidcProviderOptions {
  const at = `${ROOT}.providers.${name}`;
  const raw = provider as unknown as Record<string, unknown>;
  checkUrls(at, raw, isRelaxedEnv(env));

  // Floor (see buildOidcOptions): a missing, NaN, string or huge skew switches the exp, iat and nbf checks off.
  const skew = provider.clockSkewSeconds;
  if (!Number.isInteger(skew) || skew < 0 || skew > 300) fail(`${at}.clockSkewSeconds must be an integer from 0 to 300`);

  // The schema's typeof passes NaN and Infinity, which a JS config file can hold; no claim ever equals them.
  for (const [k, v] of Object.entries(provider.requiredClaims ?? {})) {
    if (typeof v === 'number' && !Number.isFinite(v)) fail(`${at}.requiredClaims.${k} must be a finite number`);
  }

  const source = sourceOf(raw);
  if (source.preset === 'entra' && source.tenant !== ENTRA_ORGANIZATIONS && asciiLower(source.tenant) === ENTRA_CONSUMER_TENANT) {
    fail(`${at}.tenant is the tenant of personal Microsoft accounts; the entra preset signs in work or school accounts only`);
  }
  if (source.preset === 'entra' && source.tenant === ENTRA_ORGANIZATIONS && source.tenants === undefined) {
    extra.log?.warn({ configPath: at }, '${configPath}.tenant is organizations without tenants, so no tenant can sign in until an OidcIssuerTenants service admits one');
  }
  const presetId = provider.preset ?? null;
  const preset = presetId ? OIDC_PRESETS[presetId] : null;
  const idToken = preset ? preset.idToken : true;

  const claims: OidcClaimsMapping = { ...(preset?.claims ?? DEFAULT_CLAIMS), ...defined(provider.claims) };
  if (MUTABLE_SUBJECT_CLAIMS.has(lastSegment(claims.subject).toLowerCase())) {
    fail(`${at}.claims.subject must be an immutable subject, never email, upn, preferred_username, login or name`);
  }

  const configuredScopes = provider.scopes ?? preset?.scopes ?? ['openid', 'email', 'profile'];
  const scopes = idToken && !configuredScopes.includes('openid') ? ['openid', ...configuredScopes] : [...configuredScopes];
  const subjectScope = preset?.subjectScope ?? null;
  if (subjectScope === 'tid' && !scopes.includes('profile')) fail(`${at}.scopes must include profile: the subject reads oid, which Entra sends only with it`);

  if (provider.access && !Array.isArray(provider.access.scopes)) fail(`${at}.access.scopes must be a list of scopes`);
  if (provider.access?.incrementalScopes !== undefined && !Array.isArray(provider.access.incrementalScopes)) fail(`${at}.access.incrementalScopes must be a list of scopes`);
  const offline: OidcOfflineStrategy = preset?.offline ?? OFFLINE_ACCESS;
  const access: OidcAccessOptions | null = provider.access
    ? { scopes: [...provider.access.scopes], incrementalScopes: [...(provider.access.incrementalScopes ?? [])], offline }
    : null;
  // An Entra access token is for one resource, and a refresh asks for access.scopes with the scope it wants.
  if (access !== null && presetId === 'entra') {
    const resources = new Set([...access.scopes, ...access.incrementalScopes].map(entraResourceOf).filter((r): r is string => r !== null));
    if (resources.size > 1) fail(`${at}.access names scopes of more than one resource: an Entra access token is for one resource`);
  }
  const loginScopes = access === null ? scopes : [...new Set([...scopes, ...access.scopes, ...[offlineScopeOf(offline)].filter((x): x is string => x !== null)])];

  // Floor (see buildOidcOptions): the strategy reads these switches as truthy, so only true may turn one on.
  const linking = { jit: provider.linking?.jit === true, byVerifiedEmail: provider.linking?.byVerifiedEmail === true };
  if (extra.log) {
    const global = extra.linking ?? { jit: false, byVerifiedEmail: false };
    for (const k of ['jit', 'byVerifiedEmail'] as const) {
      if (linking[k] && !global[k]) {
        extra.log.warn({ configPath: at, linkingSwitch: k }, '${configPath}.linking.${linkingSwitch} is on but authn.linking.${linkingSwitch} is off, so it has no effect');
      }
    }
  }

  return deepFreeze({
    name,
    strategy: `oidc:${name}` as OidcStrategyName,
    preset: presetId,
    source,
    idToken,
    issuer: idToken ? resolveIssuer(source) : null,
    issuerAliases: preset?.issuerAliases ? [...preset.issuerAliases] : [],
    discovery: idToken ? resolveDiscovery(source) : null,
    tenantIssuer: idToken ? resolveTenantIssuer(source) : null,
    issuerTenant: idToken ? resolveIssuerTenant(source) : null,
    endpoints: idToken ? null : { ...resolveEndpoints(source) },
    clientId: provider.clientId,
    clientSecret: redacted(provider.clientSecret.secret),
    tokenEndpointAuth: provider.tokenEndpointAuth ?? preset?.tokenEndpointAuth ?? 'client_secret_basic',
    redirectUri: provider.redirectUri ?? null,
    scopes: loginScopes,
    claims,
    subjectScope,
    directoryTenants: presetId === 'entra',
    algorithms: [...provider.algorithms],
    clockSkewSeconds: skew,
    // The subject of a plain OAuth2 provider comes from userinfo, so it is always on.
    userinfo: idToken ? (provider.userinfo ?? 'auto') : true,
    requiredClaims: defined(provider.requiredClaims) as Record<string, string | number | boolean>,
    authorizationParams: defined(provider.authorizationParams) as OidcAuthorizationParams,
    linking,
    logout: { storeIdToken: provider.logout?.storeIdToken === true, postLogoutRedirectUri: provider.logout?.postLogoutRedirectUri ?? null },
    access,
  });
}

/**
 * The options of a validated `authn.oidc` (design §22.15): the preset merge, the https rule outside development and test,
 * the subject mapping and the linking warnings. The shape, the names, the redirects and the defaults are the schema's.
 * Throws InvalidOption naming the provider and the key; a message never carries a configured value.
 *
 * The floors below repeat a schema rule where a bad value would fail open, for a config the schema never saw: the
 * controller is found by a directory scan, so it can serve an app that never ran OidcBootstrapper.
 */
export function buildOidcOptions(config: ConfiguredOidc, env: string | undefined, extra: BuildOidcOptionsExtra = {}): OidcOptions {
  for (const k of ['success', 'failure'] as const) {
    const path: unknown = config.redirects?.[k];
    if (typeof path !== 'string' || !APP_PATH.test(path)) fail(`${ROOT}.redirects.${k} must be an app-relative path: one leading '/', never '//' or '/\\'`);
  }
  const providers = new Map(Object.entries(config.providers).map(([name, provider]) => [name, buildProvider(name, provider, env, extra)] as const));
  return Object.freeze({ providers, redirects: Object.freeze({ ...config.redirects }) });
}
