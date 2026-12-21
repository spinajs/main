import { OIDC_PRESET_IDS, OIDC_SIGNING_ALGORITHMS } from '../contracts.js';
import type { OidcReservedParam } from '../contracts.js';
import { registerConfigurationSchemaAtImport } from '@spinajs/configuration';
import { rateLimitsSchema } from '@spinajs/http';
import type { RateLimitDefaults } from '@spinajs/http';

export const OIDC_RESERVED_PARAMS: readonly OidcReservedParam[] = Object.freeze(['response_type', 'response_mode', 'client_id', 'redirect_uri', 'scope', 'state', 'nonce', 'code_challenge', 'code_challenge_method', 'request', 'request_uri', 'max_age', 'acr_values'] satisfies OidcReservedParam[]);

export const OIDC_PROVIDER_NAME_PATTERN = '^[a-z0-9_-]{1,59}$';
/**
 * One leading '/', never '//' or '/\' (protocol-relative URLs), and no control character, space or backslash anywhere:
 * browsers drop tabs and newlines from a Location, so '/\t/evil.example' would become '//evil.example'.
 */
export const OIDC_APP_PATH_PATTERN = '^/(?![/\\\\])[^\\x00-\\x20\\x7f\\\\]*$';
export const OIDC_ENTRA_TENANT_PATTERN = '^[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}$';
/** A host name with an optional port; no scheme, path, credentials or empty labels. */
export const OIDC_HOST_PATTERN = '^(?!-)[A-Za-z0-9-]{1,63}(?<!-)(\\.(?!-)[A-Za-z0-9-]{1,63}(?<!-))*(:(6553[0-5]|655[0-2][0-9]|65[0-4][0-9]{2}|6[0-4][0-9]{3}|[1-5][0-9]{4}|[1-9][0-9]{0,3}))?$';
/** A single path segment, never '.' or '..'. */
export const OIDC_SEGMENT_PATTERN = '^[A-Za-z0-9_-][A-Za-z0-9._-]*$';
/** RFC 6749 §3.3 scope-token. */
const SCOPE_TOKEN_PATTERN = '^[\\x21\\x23-\\x5B\\x5D-\\x7E]+$';

const SOURCE_KEYS = ['issuer', 'tenant', 'tenants', 'baseUrl', 'realm', 'domain', 'authorizationServer', 'host'] as const;

const claimPath = { anyOf: [{ type: 'string', minLength: 1 }, { type: 'array', minItems: 1, items: { type: 'string', minLength: 1 } }] };
// const null first: with coerceTypes, the string branch would turn null into ''.
const optionalClaimPath = { anyOf: [{ const: null }, ...claimPath.anyOf] };

/** The source keys a branch takes; every other source key is refused with a false schema, which names the key. */
function only(...allowed: (typeof SOURCE_KEYS)[number][]): Record<string, false> {
  return Object.fromEntries(SOURCE_KEYS.filter((k) => !allowed.includes(k)).map((k) => [k, false]));
}

const branch = (preset: string, then: Record<string, unknown>) => ({
  if: { type: 'object', properties: { preset: { const: preset } }, required: ['preset'] },
  then: { type: 'object', ...then },
});

const PROVIDER_MEMBERS = [
  'preset', 'issuer', 'tenant', 'tenants', 'baseUrl', 'realm', 'domain', 'authorizationServer', 'host', 'clientId', 'clientSecret', 'tokenEndpointAuth',
  'redirectUri', 'scopes', 'claims', 'algorithms', 'clockSkewSeconds', 'userinfo', 'requiredClaims', 'authorizationParams', 'linking', 'logout',
  'access',
];

/** One authn.oidc.providers.<name> entry (OidcProviderConfig). The https rule, the subject rule and the env are checked by buildOidcOptions. */
export const AUTHN_OIDC_PROVIDER_SCHEMA = {
  type: 'object',
  propertyNames: { enum: PROVIDER_MEMBERS },
  required: ['clientId', 'clientSecret'],
  properties: {
    preset: { type: 'string', enum: [...OIDC_PRESET_IDS] },
    issuer: { type: 'string', minLength: 1 },
    tenant: { anyOf: [{ const: 'organizations' }, { type: 'string', pattern: OIDC_ENTRA_TENANT_PATTERN }] },
    tenants: { type: 'array', uniqueItems: true, maxItems: 1000, items: { type: 'string', pattern: OIDC_ENTRA_TENANT_PATTERN } },
    baseUrl: { type: 'string', minLength: 1 },
    realm: { type: 'string', pattern: OIDC_SEGMENT_PATTERN },
    domain: { type: 'string', pattern: OIDC_HOST_PATTERN },
    authorizationServer: { anyOf: [{ const: null }, { type: 'string', pattern: OIDC_SEGMENT_PATTERN }] },
    host: { type: 'string', pattern: OIDC_HOST_PATTERN },

    clientId: { type: 'string', minLength: 1 },
    clientSecret: {
      type: 'object',
      propertyNames: { enum: ['secret'] },
      required: ['secret'],
      properties: { secret: { type: 'string', minLength: 1 } },
    },
    tokenEndpointAuth: { type: 'string', enum: ['client_secret_basic', 'client_secret_post'] },
    redirectUri: { type: 'string', minLength: 1 },
    scopes: { type: 'array', uniqueItems: true, items: { type: 'string', pattern: SCOPE_TOKEN_PATTERN } },
    claims: {
      type: 'object',
      propertyNames: { enum: ['subject', 'email', 'emailVerified', 'name', 'groups'] },
      properties: { subject: claimPath, email: optionalClaimPath, emailVerified: optionalClaimPath, name: optionalClaimPath, groups: optionalClaimPath },
    },
    algorithms: { type: 'array', minItems: 1, uniqueItems: true, items: { type: 'string', enum: [...OIDC_SIGNING_ALGORITHMS] }, default: [...OIDC_SIGNING_ALGORITHMS] },
    clockSkewSeconds: { type: 'integer', minimum: 0, maximum: 300, default: 30 },
    userinfo: { type: 'boolean' },
    // ajv-keywords' typeof, not a type union: coerceTypes would turn null into '' or 2 into '2', and a union logs a strict-mode warning.
    requiredClaims: { type: 'object', default: {}, additionalProperties: { typeof: ['string', 'number', 'boolean'] } },
    authorizationParams: {
      type: 'object',
      default: {},
      propertyNames: { not: { enum: [...OIDC_RESERVED_PARAMS] } },
      additionalProperties: { type: 'string' },
    },
    linking: {
      type: 'object',
      default: {},
      propertyNames: { enum: ['jit', 'byVerifiedEmail'] },
      properties: { jit: { type: 'boolean', default: false }, byVerifiedEmail: { type: 'boolean', default: false } },
    },
    logout: {
      type: 'object',
      propertyNames: { enum: ['storeIdToken', 'postLogoutRedirectUri'] },
      properties: { storeIdToken: { type: 'boolean', default: false }, postLogoutRedirectUri: { type: 'string', minLength: 1 } },
    },
    access: {
      type: 'object',
      propertyNames: { enum: ['scopes', 'incrementalScopes'] },
      required: ['scopes'],
      properties: {
        scopes: { type: 'array', uniqueItems: true, maxItems: 30, items: { type: 'string', pattern: SCOPE_TOKEN_PATTERN } },
        incrementalScopes: { type: 'array', uniqueItems: true, maxItems: 30, default: [], items: { type: 'string', pattern: SCOPE_TOKEN_PATTERN } },
      },
    },
  },
  allOf: [
    {
      if: { type: 'object', not: { required: ['preset'] } },
      then: { type: 'object', required: ['issuer'], properties: only('issuer') },
    },
    branch('google', { properties: only() }),
    branch('entra', {
      required: ['tenant'],
      properties: only('tenant', 'tenants'),
      if: { type: 'object', properties: { tenant: { const: 'organizations' } }, required: ['tenant'] },
      else: { type: 'object', properties: { tenants: false } },
    }),
    branch('keycloak', { required: ['baseUrl', 'realm'], properties: only('baseUrl', 'realm') }),
    branch('auth0', { required: ['domain'], properties: only('domain') }),
    branch('okta', { required: ['domain'], properties: only('domain', 'authorizationServer') }),
    branch('github', { properties: { ...only('host'), userinfo: { const: true } } }),
  ],
};

/**
 * The fixed-window limit of the anonymous OIDC routes, per client address. Generous: an office behind one NAT address
 * signing in at once makes a begin and a callback per login. `authn.oidc.rateLimit.<name>` overrides it, `false` there
 * takes it off the route. Back-channel logout has none: a refused logout token leaves alive a session that should end.
 */
export const AUTHN_OIDC_RATE_LIMITS: RateLimitDefaults<'begin' | 'callback'> = Object.freeze({
  begin: Object.freeze({ limit: 60, windowSeconds: 60, by: 'ip' }),
  callback: Object.freeze({ limit: 60, windowSeconds: 60, by: 'ip' }),
});

/**
 * The fixed-window limit of the OIDC routes that need a session, per principal: while an admin impersonates a user, that
 * is the user, so an impersonator spends the user's budget. `authn.oidc.rateLimit.<name>` overrides it, `false` there
 * takes it off the route.
 */
export const AUTHN_OIDC_SESSION_RATE_LIMITS: RateLimitDefaults<'link' | 'reauth'> = Object.freeze({
  link: Object.freeze({ limit: 10, windowSeconds: 600, by: 'principal' }),
  // Each call is an outbound round trip to the provider.
  reauth: Object.freeze({ limit: 10, windowSeconds: 300, by: 'principal' }),
});

export const AUTHN_OIDC_RATE_LIMITED_ROUTES: Readonly<Record<keyof typeof AUTHN_OIDC_RATE_LIMITS | keyof typeof AUTHN_OIDC_SESSION_RATE_LIMITS, string>> = Object.freeze({
  begin: 'GET /auth/oidc/:provider',
  callback: 'GET /auth/oidc/:provider/callback',
  link: 'POST and DELETE /auth/oidc/:provider/link',
  reauth: 'GET /auth/oidc/:provider/reauth',
});

/** authn.oidc (OidcConfig), a module of its own: the app's configuration validates it and fills the defaults. */
export const AUTHN_OIDC_CONFIGURATION_SCHEMA = {
  $id: 'spinajs/authn-oidc.configuration.schema.json',
  $configurationModule: 'authn.oidc',
  description: 'OpenID Connect providers and redirects (authn.oidc.*)',
  type: 'object',
  propertyNames: { enum: ['providers', 'redirects', 'rateLimit'] },
  properties: {
    providers: {
      type: 'object',
      default: {},
      propertyNames: { pattern: OIDC_PROVIDER_NAME_PATTERN },
      additionalProperties: AUTHN_OIDC_PROVIDER_SCHEMA,
    },
    redirects: {
      type: 'object',
      default: {},
      propertyNames: { enum: ['success', 'failure'] },
      properties: {
        success: { type: 'string', pattern: OIDC_APP_PATH_PATTERN, default: '/' },
        failure: { type: 'string', pattern: OIDC_APP_PATH_PATTERN, default: '/' },
      },
    },
    rateLimit: rateLimitsSchema({ ...AUTHN_OIDC_RATE_LIMITS, ...AUTHN_OIDC_SESSION_RATE_LIMITS }, AUTHN_OIDC_RATE_LIMITED_ROUTES, 'The per-route limits (@RateLimit) of the OIDC routes; read once when the routes mount.', { headers: false }),
  },
};

registerConfigurationSchemaAtImport(AUTHN_OIDC_CONFIGURATION_SCHEMA);
