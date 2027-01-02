/** What the core's registry, audit and boot make of this package; the flows over the same service are in the other files. */
import 'mocha';
import { expect } from 'chai';
import { disposeTestApps } from '@spinajs/testing';
import { AuthnService, StrategyRegistry } from '@spinajs/authn';

import { OidcController } from '../src/controllers/OidcController.js';
import { oidcApp } from './support/oidc-app.js';
import { world } from './support/world.js';

describe('authn-oidc under the core service', () => {
  afterEach(disposeTestApps);

  it('the registry lists the oidc:<name> service and picks it only for its own provider', async () => {
    const registry = await (await world()).app.resolve(StrategyRegistry);
    expect(registry.strategies().map((s) => s.name)).to.deep.eq(['oidc:corp']);
    expect(registry.candidates({ kind: 'external', provider: 'oidc:corp', payload: {} }).map((s) => s.name)).to.deep.eq(['oidc:corp']);
    expect(registry.candidates({ kind: 'external', provider: 'oidc:other', payload: {} })).to.deep.eq([]);
  });

  it('the audit tells an unreachable provider from a refused login; the caller gets one reason', async () => {
    const w = await world();
    const refused = { status: 'failure', reason: 'invalid_credentials' };
    const credentials = await w.credentials({ claims: { sub: 'kc-1' } });
    w.idp.fail(w.idp.tokenUrl, new TypeError('fetch failed'));
    expect(await w.service.authenticate(credentials, w.ctx())).to.deep.eq(refused);
    expect(w.events.all().at(-1)).to.deep.include({ type: 'login', outcome: 'failure', reason: 'strategy_error', strategy: 'oidc:corp', data: { error: 'TypeError' } });
    w.idp.restore(w.idp.tokenUrl);
    expect(await w.service.authenticate(credentials, w.ctx())).to.deep.eq(refused);
    expect(w.events.all().at(-1)).to.deep.include({ type: 'login', outcome: 'failure', reason: 'invalid_credentials' });
  });

  it('the controller does not boot where the AuthnService cannot be built', async () => {
    const app = await oidcApp('test', {}, [], (c) => {
      c.register((): AuthnService => {
        throw new Error('no IdentityStore');
      }).as(AuthnService);
    });
    const boot = async () => app.resolve(OidcController);
    expect(String(await boot().catch((e: unknown) => e))).to.contain('no IdentityStore');
  });
});
