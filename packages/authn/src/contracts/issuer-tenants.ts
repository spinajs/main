/**
 * Which directory tenants (Microsoft Entra `tid`) may sign in through an external provider. The OIDC strategy asks at
 * login, link and re-authentication, after the provider's token is validated and before the core sees the subject;
 * `false` is the uniform login failure. It is not asked per request: a tenant that stops being admitted keeps its
 * sessions until whoever blocked it revokes them.
 */
export abstract class OidcIssuerTenants {
  /** `provider`: the name in `authn.oidc.providers` (not the strategy name); `tid`: a lower-case tenant GUID. */
  abstract allows(provider: string, tid: string): Promise<boolean>;
}

/** Where a multi-tenant issuer template names the tenant, as Microsoft's organizations discovery document writes it. */
export const TENANT_ISSUER_PLACEHOLDER = '{tenantid}';

const TENANT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Lower-case only: Entra writes tids lower-case in tid and iss, and a second spelling would be a second tenant key. */
export const isTenantId = (v: unknown): v is string => typeof v === 'string' && TENANT_ID.test(v);

/**
 * The tenant of a token from a multi-tenant issuer: its own `tid`, when its `iss` is `template` with that tid in place of
 * the placeholder and the tid is not `refused`; else null.
 */
export function tenantOfIssuer(template: string, claims: Readonly<Record<string, unknown>>, refused: readonly string[] = []): string | null {
  const tid = claims.tid;
  if (!isTenantId(tid) || refused.includes(tid)) return null;
  const at = template.indexOf(TENANT_ISSUER_PLACEHOLDER);
  if (at < 0 || template.includes(TENANT_ISSUER_PLACEHOLDER, at + 1)) return null;
  const expected = template.slice(0, at) + tid + template.slice(at + TENANT_ISSUER_PLACEHOLDER.length);
  return claims.iss === expected ? tid : null;
}
