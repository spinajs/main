import { InvalidArgument } from '@spinajs/exceptions';
import { TENANT_ISSUER_PLACEHOLDER } from '@spinajs/authn/contracts';
import { OFFLINE_ACCESS } from './contracts.js';
import type { OidcClaimsMapping, OidcEndpoints, OidcPreset, OidcPresetId, OidcProviderSource, OidcTenantIssuer } from './contracts.js';
import { deepFreeze } from './support.js';

const OIDC_SCOPES = ['openid', 'email', 'profile'];

export const DEFAULT_CLAIMS: OidcClaimsMapping = deepFreeze({ subject: 'sub', email: 'email', emailVerified: 'email_verified', name: 'name', groups: 'groups' });

const GITHUB_HOST = 'github.com';

const ENTRA_HOST = 'https://login.microsoftonline.com';
export const ENTRA_ORGANIZATIONS = 'organizations';
/** The issuer the organizations discovery document names; a token's iss carries its own tid in place of the placeholder. */
export const ENTRA_ORGANIZATIONS_ISSUER = `${ENTRA_HOST}/${TENANT_ISSUER_PLACEHOLDER}/v2.0`;
const ENTRA_ORGANIZATIONS_LOCATION = `${ENTRA_HOST}/${ENTRA_ORGANIZATIONS}/v2.0`;
/** The tid of every personal Microsoft account token; a work or school login never carries it. */
export const ENTRA_CONSUMER_TENANT = '9188040d-6c67-4c5b-b112-36a304b66dad';

export const OIDC_PRESETS: Readonly<Record<OidcPresetId, OidcPreset>> = deepFreeze({
  google: {
    id: 'google',
    idToken: true,
    issuer: 'https://accounts.google.com',
    // Google documents both forms of iss in its ID tokens.
    issuerAliases: ['accounts.google.com'],
    scopes: OIDC_SCOPES,
    claims: { ...DEFAULT_CLAIMS, groups: null },
    tokenEndpointAuth: 'client_secret_basic',
    offline: 'access-type',
  },
  entra: {
    id: 'entra',
    idToken: true,
    issuer: 'https://login.microsoftonline.com/{tenant}/v2.0',
    scopes: OIDC_SCOPES,
    // oid is the user's id in the tenant (and in Graph); sub is pairwise per app. Entra's email is mutable and unverified (nOAuth).
    claims: { ...DEFAULT_CLAIMS, subject: 'oid', emailVerified: null },
    subjectScope: 'tid',
    tokenEndpointAuth: 'client_secret_basic',
    offline: OFFLINE_ACCESS,
  },
  keycloak: {
    id: 'keycloak',
    idToken: true,
    issuer: '{baseUrl}/realms/{realm}',
    scopes: OIDC_SCOPES,
    claims: DEFAULT_CLAIMS,
    tokenEndpointAuth: 'client_secret_basic',
    offline: OFFLINE_ACCESS,
  },
  auth0: {
    id: 'auth0',
    idToken: true,
    issuer: 'https://{domain}/',
    scopes: OIDC_SCOPES,
    // Auth0 sends groups only through a namespaced custom claim the app names.
    claims: { ...DEFAULT_CLAIMS, groups: null },
    tokenEndpointAuth: 'client_secret_basic',
    offline: OFFLINE_ACCESS,
  },
  okta: {
    id: 'okta',
    idToken: true,
    issuer: 'https://{domain}/oauth2/{authorizationServer}',
    scopes: OIDC_SCOPES,
    claims: DEFAULT_CLAIMS,
    tokenEndpointAuth: 'client_secret_basic',
    offline: OFFLINE_ACCESS,
  },
  github: {
    id: 'github',
    idToken: false,
    endpoints: githubEndpoints(GITHUB_HOST),
    scopes: ['read:user', 'user:email'],
    claims: { subject: 'id', email: 'email', emailVerified: null, name: 'name', groups: null },
    tokenEndpointAuth: 'client_secret_post',
    offline: 'none',
  },
} satisfies Record<OidcPresetId, OidcPreset>);

function githubEndpoints(host: string): OidcEndpoints {
  return {
    authorization: `https://${host}/login/oauth/authorize`,
    token: `https://${host}/login/oauth/access_token`,
    userinfo: host === GITHUB_HOST ? 'https://api.github.com/user' : `https://${host}/api/v3/user`,
  };
}

const fill = (template: string, values: Readonly<Record<string, string>>): string => template.replace(/\{(\w+)\}/g, (_, k: string) => values[k]);

// A loop, not /\/+$/: that regex backtracks quadratically on a long run of slashes followed by another character.
function trimTrailingSlashes(s: string): string {
  let end = s.length;
  while (end > 0 && s[end - 1] === '/') end--;
  return s.slice(0, end);
}

/** The issuer a source resolves to; throws for GitHub, which has none. Inputs are assumed checked by the config reader. */
export function resolveIssuer(source: OidcProviderSource): string {
  switch (source.preset) {
    case undefined:
      return source.issuer;
    case 'google':
      return OIDC_PRESETS.google.issuer!;
    case 'entra':
      return source.tenant === ENTRA_ORGANIZATIONS ? ENTRA_ORGANIZATIONS_ISSUER : fill(OIDC_PRESETS.entra.issuer!, { tenant: source.tenant.toLowerCase() });
    case 'keycloak':
      return fill(OIDC_PRESETS.keycloak.issuer!, { baseUrl: trimTrailingSlashes(source.baseUrl), realm: source.realm });
    case 'auth0':
      return fill(OIDC_PRESETS.auth0.issuer!, { domain: source.domain });
    case 'okta':
      return source.authorizationServer === null ? `https://${source.domain}` : fill(OIDC_PRESETS.okta.issuer!, { domain: source.domain, authorizationServer: source.authorizationServer ?? 'default' });
    case 'github':
      throw new InvalidArgument('authn-oidc: the github preset has no issuer');
  }
}

/** Where discovery is fetched when that is not the issuer (Entra organizations); else null. */
export function resolveDiscovery(source: OidcProviderSource): string | null {
  return source.preset === 'entra' && source.tenant === ENTRA_ORGANIZATIONS ? ENTRA_ORGANIZATIONS_LOCATION : null;
}

/** The multi-tenant issuer rule of a source (Entra organizations); null for an exact issuer. */
export function resolveTenantIssuer(source: OidcProviderSource): OidcTenantIssuer | null {
  return source.preset === 'entra' && source.tenant === ENTRA_ORGANIZATIONS ? { template: ENTRA_ORGANIZATIONS_ISSUER, refused: [ENTRA_CONSUMER_TENANT] } : null;
}

/**
 * The directory tenant a source's issuer names: the tenant of a single-tenant `entra` source, lower-cased as in the issuer;
 * null for organizations, whose issuer names no single tenant, and for every other source.
 */
export function resolveIssuerTenant(source: OidcProviderSource): string | null {
  return source.preset === 'entra' && source.tenant !== ENTRA_ORGANIZATIONS ? source.tenant.toLowerCase() : null;
}

/** The fixed endpoints of a plain OAuth2 source (GitHub); throws for the others, which use discovery. */
export function resolveEndpoints(source: OidcProviderSource): OidcEndpoints {
  if (source.preset !== 'github') {
    throw new InvalidArgument(`authn-oidc: the ${source.preset ?? 'generic'} source finds its endpoints by discovery`);
  }
  return githubEndpoints(source.host ?? GITHUB_HOST);
}
