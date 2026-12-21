import { Injectable, PerChildInstance } from '@spinajs/di';
import { Config } from '@spinajs/configuration';
import { asciiLower } from '@spinajs/util';
import { OidcIssuerTenants } from '@spinajs/authn/contracts';

// ConfigOidcIssuerTenants reads authn.oidc, so this module loads the schema that owns it even when nothing else did.
import './options/schema.js';
import type { OidcExternalSubject, OidcProviderConfig, OidcProviderSource } from './contracts.js';
import type { OidcProviderOptions } from './options/options.js';
import { tidOf } from './claims.js';
import { ENTRA_ORGANIZATIONS } from './presets.js';

export { OidcIssuerTenants, TENANT_ISSUER_PLACEHOLDER, isTenantId, tenantOfIssuer } from '@spinajs/authn/contracts';

/**
 * K1 for one validated subject: a provider with directory tenants admits only a tid `tenants` allows; any other provider is
 * never asked. Every path that yields a subject (login, reauth, link, plan 2's consent and bearer) calls this one rule.
 */
export async function admitsTenantOf(tenants: OidcIssuerTenants | null | undefined, options: OidcProviderOptions, external: OidcExternalSubject): Promise<boolean> {
  if (!options.directoryTenants) return true;
  const tid = tidOf(external.claims.raw);
  return tid !== null && tenants !== undefined && tenants !== null && (await tenants.allows(options.name, tid));
}

/** The directory tenants a provider's own configuration admits; null for a provider without directory tenants. */
export function configuredTenantsOf(source: OidcProviderSource): readonly string[] | null {
  if (source.preset !== 'entra') return null;
  if (source.tenant === ENTRA_ORGANIZATIONS) return (source.tenants ?? []).map(asciiLower);
  return [asciiLower(source.tenant)];
}

/** K1 default: the tenants `authn.oidc.providers.<name>` lists. One per container, so it reads the configuration OidcProviders reads. */
@PerChildInstance()
@Injectable(OidcIssuerTenants)
export class ConfigOidcIssuerTenants extends OidcIssuerTenants {
  @Config('authn.oidc.providers')
  protected Providers: Readonly<Record<string, OidcProviderConfig>> | undefined;

  public async allows(provider: string, tid: string): Promise<boolean> {
    const providers = this.Providers ?? {};
    if (!Object.hasOwn(providers, provider)) return false;
    return configuredTenantsOf(providers[provider])?.includes(tid) ?? false;
  }
}
