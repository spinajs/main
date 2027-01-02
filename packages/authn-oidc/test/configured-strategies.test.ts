import 'mocha';
import { expect } from 'chai';
import { MemoryNonceStore, StrategyRegistry } from '@spinajs/authn';
import { NonceStore } from '@spinajs/authn/contracts';
import { disposeTestApps } from '@spinajs/testing';

import { OidcHttpClient } from '../src/http/client.js';
import { OidcProviders } from '../src/providers.js';
import { OidcStrategy } from '../src/strategy.js';
import { FAKE_CLIENT_ID, FAKE_CLIENT_SECRET, FAKE_ISSUER, FakeIdp } from './support/fake-idp.js';
import { oidcApp } from './support/oidc-app.js';
import { world } from './support/world.js';

const provider = { issuer: FAKE_ISSUER, clientId: FAKE_CLIENT_ID, clientSecret: { secret: FAKE_CLIENT_SECRET } };

describe('OIDC providers listed in authn.strategies', () => {
  afterEach(disposeTestApps);

  const appWith = async (strategies: { name: string; service: string }[]) =>
    oidcApp('test', { strategies, oidc: { providers: { corp: provider, partner: provider } } }, [
      [OidcHttpClient, await FakeIdp.withSharedKeys()],
      [NonceStore, new MemoryNonceStore()],
    ]);

  const refusalOf = async (strategies: { name: string; service: string }[]): Promise<string> => {
    try {
      await (await appWith(strategies)).resolve(StrategyRegistry);
    } catch (err) {
      return (err as Error).message;
    }
    return expect.fail('expected the start to fail');
  };

  it('builds one strategy for each entry, over the provider its name ends with', async () => {
    const app = await appWith([
      { name: 'oidc:partner', service: 'OidcStrategy' },
      { name: 'oidc:corp', service: 'OidcStrategy' },
    ]);

    const strategies = (await app.resolve(StrategyRegistry)).strategies() as readonly OidcStrategy[];

    expect(strategies.map((s) => s.name)).to.deep.eq(['oidc:partner', 'oidc:corp']);
    const providers = await app.resolve(OidcProviders);
    expect(strategies.map((s) => s.provider)).to.have.ordered.members([providers.provider('partner'), providers.provider('corp')]);
  });

  it('stops the start on an entry that names its provider as the service, and says what to write', async () => {
    const message = await refusalOf([{ name: 'oidc:corp', service: 'oidc:corp' }]);
    expect(message).to.match(/^authn\.strategies entry "oidc:corp": .*"oidc:corp" \(registered: .*"OidcStrategy".*\); set its service to one of these$/);
  });

  it('stops the start on a provider that is not configured, and on a name without the oidc: prefix', async () => {
    expect(await refusalOf([{ name: 'oidc:other', service: 'OidcStrategy' }])).to.contain('no provider named "other" in authn.oidc.providers (configured: corp, partner)');
    expect(await refusalOf([{ name: 'corp', service: 'OidcStrategy' }])).to.contain('authn.strategies.0');
  });

  it('stores a link under oidc:<name>', async () => {
    const w = await world({ linking: { jit: true, byVerifiedEmail: false }, provider: { linking: { jit: true } } });
    await w.roundTrip({ claims: { sub: 'user-1' } });
    expect(await w.links.find('oidc:corp', 'user-1')).to.include({ provider: 'oidc:corp', subject: 'user-1' });
  });
});
