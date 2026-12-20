import { UnexpectedServerError } from '@spinajs/exceptions';
import { isTenantId } from '@spinajs/authn/contracts';

import { ENTRA_ORGANIZATIONS } from './presets.js';

/** Directory role template ids that may grant tenant-wide admin consent (Microsoft Learn, "Grant tenant-wide admin consent"). */
export const ENTRA_ADMIN_CONSENT_ROLES: readonly string[] = Object.freeze([
  '62e90394-69f5-4237-9190-012177145e10', // Global Administrator
  'e8611ab8-c189-46e8-94e1-60213ab1f814', // Privileged Role Administrator
  '158c047a-c907-4556-b7ef-446551a6b5f7', // Cloud Application Administrator
  '9b895d92-2cd3-44c7-9d02-a6ac2d5ea5c3', // Application Administrator
]);

function organizationsPath(endpoint: string): { url: URL; rest: string[] } {
  const url = new URL(endpoint);
  const [, first, ...rest] = url.pathname.split('/');
  if (first !== ENTRA_ORGANIZATIONS) throw new UnexpectedServerError('authn-oidc: not an Entra organizations endpoint');
  return { url, rest };
}

/** A tenant's own copy of an organizations endpoint (authorize, token): the first path segment names the tenant. */
export function entraTenantEndpoint(endpoint: string, tid: string): string {
  if (!isTenantId(tid)) throw new UnexpectedServerError('authn-oidc: not a tenant id');
  const { url, rest } = organizationsPath(endpoint);
  url.pathname = ['', tid, ...rest].join('/');
  return url.toString();
}

/** The v2 admin consent endpoint next to an organizations authorization endpoint. */
export function entraAdminConsentEndpoint(authorization: string): string {
  const { url } = organizationsPath(authorization);
  return `${url.origin}/${ENTRA_ORGANIZATIONS}/v2.0/adminconsent`;
}

const GRAPH_RESOURCE = 'https://graph.microsoft.com';
const NO_RESOURCE = new Set(['openid', 'profile', 'email', 'offline_access']);

/** The resource an Entra scope belongs to: a bare permission is Microsoft Graph's, `<resource>/<permission>` names its own. */
export function entraResourceOf(scope: string): string | null {
  if (NO_RESOURCE.has(scope)) return null;
  const cut = scope.lastIndexOf('/');
  return cut < 0 ? GRAPH_RESOURCE : scope.slice(0, cut);
}

/**
 * A member of tenant `tid` (not a guest: Entra sets idp to the home issuer for one) whose ID token lists one of `roles` in
 * `wids`, which Entra sends only when the app manifest asks for directory roles.
 */
export function isEntraDirectoryAdmin(raw: Readonly<Record<string, unknown>>, roles: readonly string[], tid: string): boolean {
  const idp = raw.idp;
  const home = idp === undefined || idp === raw.iss || idp === `https://sts.windows.net/${tid}/`;
  const wids = Array.isArray(raw.wids) ? raw.wids : [];
  return home && raw.tid === tid && wids.some((w) => typeof w === 'string' && roles.includes(w));
}
