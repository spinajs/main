import { AuthnAudit } from '@spinajs/authn';
import { IdentityLinkStore, ProviderTokenStore } from '@spinajs/authn/contracts';
import type { IdentityRef, PrincipalRef } from '@spinajs/authn/contracts';
import { publicOriginOf } from '@spinajs/authn-http';
import { Config } from '@spinajs/configuration';
import { AsyncService, Autoinject, Container, PerChildInstance } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';
import { InvalidOperation } from '@spinajs/exceptions';

import { OidcHttpClient } from '../http/client.js';
import { OidcProviders } from '../providers.js';
import type { ProviderAccessToken } from './access-token.js';
import { ProviderTokenBroker } from './broker.js';

/** K4: fresh provider access tokens for an identity. Throws ConsentRequired when the user must grant access first. */
@PerChildInstance()
export class ProviderTokens extends AsyncService {
  @Autoinject(OidcProviders)
  protected Providers: OidcProviders;

  @Autoinject(OidcHttpClient)
  protected Http: OidcHttpClient;

  @Autoinject(IdentityLinkStore)
  protected Links: IdentityLinkStore;

  @Autoinject(Container)
  protected Container: IContainer;

  @Config('authn.http.publicOrigin')
  protected PublicOrigin: string | null | undefined;

  protected broker: ProviderTokenBroker | null = null;

  public async resolve(): Promise<void> {
    const providers = new Map([...this.Providers.providerMap()].filter(([, p]) => p.options.access !== null));
    if (providers.size > 0) {
      this.broker = new ProviderTokenBroker({
        providers,
        store: await this.Container.resolve(ProviderTokenStore),
        links: this.Links,
        http: this.Http,
        audit: await this.Container.resolve(AuthnAudit),
        consentUrl: (p, s) => this.consentUrl(p, s),
      });
    }
    await super.resolve();
  }

  public async accessToken(identity: IdentityRef, provider: string, scopes?: readonly string[], opts?: { readonly action?: string }): Promise<ProviderAccessToken> {
    return this.brokerOf().accessToken(identity, provider, scopes, opts);
  }

  /** For a caller whose resource answered 401 to `token`: the next `accessToken` refreshes instead of handing the same token out. */
  public async dropAccessToken(identity: IdentityRef, provider: string, token: ProviderAccessToken): Promise<void> {
    return this.brokerOf().dropAccessToken(identity, provider, token);
  }

  public async remove(identity: IdentityRef, provider: string | undefined, reason: string, actor?: PrincipalRef): Promise<number> {
    return this.brokerOf().remove(identity, provider, reason, actor);
  }

  /** Absolute with `authn.http.publicOrigin`, else app-relative. */
  public consentUrl(provider: string, scopes: readonly string[]): string {
    return `${publicOriginOf(this.PublicOrigin) ?? ''}/auth/oidc/${encodeURIComponent(provider)}/consent?scopes=${encodeURIComponent(scopes.join(' '))}`;
  }

  protected brokerOf(): ProviderTokenBroker {
    if (!this.broker) throw new InvalidOperation('authn-oidc: no provider in authn.oidc.providers has an access block');
    return this.broker;
  }
}
