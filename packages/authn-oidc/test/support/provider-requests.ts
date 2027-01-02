import { MemoryNonceStore, NonceStore } from '@spinajs/authn';
import { NewInstance } from '@spinajs/di';

import { OidcHttpClient } from '../../src/http/client.js';
import { OidcProvider } from '../../src/provider.js';
import type { OidcTokenSet } from '../../src/provider.js';
import { oidcApp } from './oidc-app.js';
import { readOidcOptions } from './oidc-config.js';
import { FAKE_CLIENT_ID, FAKE_CLIENT_SECRET } from './fake-idp.js';

/** Opens the single requests of a provider, which `complete()` makes in one go. */
@NewInstance()
export class ProviderRequests extends OidcProvider {
  public override exchangeCode(...args: Parameters<OidcProvider['exchangeCode']>): Promise<OidcTokenSet> {
    return super.exchangeCode(...args);
  }

  public override fetchUserinfo(endpoint: string, accessToken: string): Promise<Readonly<Record<string, unknown>>> {
    return super.fetchUserinfo(endpoint, accessToken);
  }
}

/** A provider configured with `config` over `http`. Close its app with `disposeTestApps`. */
export async function providerRequests(http: OidcHttpClient, config: Record<string, unknown>): Promise<ProviderRequests> {
  const app = await oidcApp('production', {}, [[OidcHttpClient, http], [NonceStore, new MemoryNonceStore()]]);
  const options = readOidcOptions({ providers: { corp: { clientId: FAKE_CLIENT_ID, clientSecret: { secret: FAKE_CLIENT_SECRET }, ...config } } }, 'production').providers.get('corp')!;
  return app.container.resolve(ProviderRequests, [options, false]);
}
