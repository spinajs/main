import 'mocha';
import chai, { expect } from 'chai';
import chaiAsPromised from 'chai-as-promised';
import type { IContainer } from '@spinajs/di';
import { InvalidOption } from '@spinajs/exceptions';
import { HTTP_CONFIGURATION_SCHEMA, RealIp, isTrustedPeer, requestProxyTrust } from '@spinajs/http';
import type { IMiddlewareContext, ProxyTrust } from '@spinajs/http';
import { AUTHN_CONFIGURATION_SCHEMA } from '@spinajs/authn/schemas';
import { createTestApp, disposeTestApps } from '@spinajs/testing';
import { MemoryTarget } from '@spinajs/log';

import { AUTHN_HTTP_CONFIGURATION_SCHEMA, AuthnRealIp, ClientIp, realIpOverrideFinding, registerAuthnHttpV3 } from '../../src/index.js';

chai.use(chaiAsPromised);

const SCHEMAS = [AUTHN_CONFIGURATION_SCHEMA, AUTHN_HTTP_CONFIGURATION_SCHEMA, HTTP_CONFIGURATION_SCHEMA];
const PROXY = '10.0.0.5';
const CLIENT = '203.0.113.7';

type Storage = { realIp?: string; ClientIp?: string; proxyTrust?: ProxyTrust };

const ctxOf = (peer: string, storage: Storage = {}) => ({ req: { headers: { 'x-forwarded-for': CLIENT }, socket: { remoteAddress: peer }, storage }, res: {}, storage }) as unknown as IMiddlewareContext;

async function appWith(config: Record<string, unknown>): Promise<IContainer> {
  return (await createTestApp({ scope: 'child', bootstrap: false, schemas: SCHEMAS, config })).container;
}

/** What the app's RealIp and ClientIp, run in that order as the server does, store for a request through PROXY. */
async function storedWith(config: Record<string, unknown>): Promise<Storage> {
  const container = await appWith(config);
  const ctx = ctxOf(PROXY);
  for (const type of [RealIp, ClientIp]) (await container.resolve<RealIp | ClientIp>(type)).onBefore(ctx);
  return ctx.storage;
}

describe('one client address: authn.http.trustProxy feeds RealIp', function () {
  this.timeout(20000);
  afterEach(disposeTestApps);

  for (const [own, shared, address] of [
    [undefined, undefined, PROXY],
    [['10.0.0.0/8'], undefined, CLIENT],
    [1, 0, CLIENT],
    [null, 1, CLIENT],
    [undefined, 1, CLIENT],
    [0, 1, PROXY],
    [false, 1, PROXY],
    [[], 1, PROXY],
  ] as const) {
    it(`authn.http.trustProxy ${JSON.stringify(own)} with http.trustProxy ${JSON.stringify(shared)}: realIp, ClientIp and the stored trust say ${address === CLIENT ? 'the client behind the proxy' : 'the proxy'}`, async () => {
      const storage = await storedWith({ authn: { http: { trustProxy: own } }, http: { trustProxy: shared } });
      expect([storage.realIp, storage.ClientIp]).to.deep.eq([address, address]);
      expect(isTrustedPeer(requestProxyTrust({ storage }), PROXY)).to.eq(address === CLIENT);
    });
  }

  it('RealIp runs before ClientIp', () => {
    expect(new AuthnRealIp().Order).to.be.lessThan(new ClientIp().Order);
  });

  it('an entry the schema cannot judge fails when RealIp is resolved, naming the key', async () => {
    for (const [config, key] of [
      [{ authn: { http: { trustProxy: ['fe80:::1'] } } }, 'authn.http.trustProxy'],
      [{ http: { trustProxy: ['fe80:::1'] } }, 'http.trustProxy'],
    ] as const) {
      const container = await appWith(config);
      await expect(container.resolve(RealIp)).to.be.rejectedWith(InvalidOption, key);
    }
  });

  it('ClientIp copies the realIp another RealIp wrote, and is the socket address without one', async () => {
    const clientIp = await (await appWith({ authn: { http: { trustProxy: 1 } } })).resolve(ClientIp);
    const written = ctxOf(PROXY, { realIp: '203.0.113.9' });
    clientIp.onBefore(written);
    expect(written.storage.ClientIp).to.eq('203.0.113.9');
    const none = ctxOf(`::ffff:${PROXY}`);
    clientIp.onBefore(none);
    expect(none.storage.ClientIp).to.eq(PROXY);
  });

  describe('an app RealIp over or under AuthnRealIp', () => {
    class AppRealIp extends RealIp {}
    class AppAuthnRealIp extends AuthnRealIp {}
    const over = (...types: unknown[]) => ({ getRegisteredTypes: () => types }) as unknown as IContainer;

    it('says nothing for AuthnRealIp or a subclass of it, nor when AuthnRealIp was never registered', () => {
      expect(realIpOverrideFinding(over(RealIp, AuthnRealIp), 1)).to.eq(undefined);
      expect(realIpOverrideFinding(over(RealIp, AuthnRealIp, AppAuthnRealIp), 1)).to.eq(undefined);
      expect(realIpOverrideFinding(over(RealIp, AppRealIp), 1)).to.eq(undefined);
    });

    it('warns for another RealIp, and is an error when authn.http.trustProxy is set', () => {
      const warning = realIpOverrideFinding(over(RealIp, AuthnRealIp, AppRealIp), null);
      expect(warning).to.include({ topic: 'proxy', level: 'warning' });
      expect(warning!.message).to.contain('AppRealIp').and.contain('AuthnRealIp');
      expect(realIpOverrideFinding(over(RealIp, AuthnRealIp, AppRealIp), 0)).to.include({ level: 'error' });
    });

    it('warns for a RealIp registered before AuthnRealIp replaced it, with or without authn.http.trustProxy', () => {
      for (const trust of [null, 1]) {
        const warning = realIpOverrideFinding(over(RealIp, AppRealIp, AuthnRealIp), trust);
        expect(warning).to.include({ topic: 'proxy', level: 'warning' });
        expect(warning!.message).to.contain('AppRealIp').and.contain('before').and.contain('AuthnRealIp');
      }
      expect(realIpOverrideFinding(over(RealIp, AppRealIp, AuthnRealIp, AppAuthnRealIp), null)).to.include({ level: 'warning' });
    });

    it('with authn.http.trustProxy set, a RealIp that ignores it fails the boot', async () => {
      const child = await appWith({ authn: { http: { trustProxy: 1 } } });
      await registerAuthnHttpV3(child);
      child.register(AppRealIp).as(RealIp);
      await expect(child.resolve(ClientIp)).to.be.rejectedWith(InvalidOption, /authn\.http\.trustProxy.*AppRealIp.*AuthnRealIp/);
    });

    it('a RealIp registered before AuthnRealIp is logged once and does not fail the boot, with authn.http.trustProxy set', async () => {
      class EarlyRealIp extends RealIp {}
      const logger = { targets: [{ name: 'Memory', type: 'MemoryTarget' }], rules: [{ name: 'authn-http', level: 'warn', target: 'Memory' }] };
      // A logger reads its targets from the root configuration, so this app is a root app.
      const { container } = await createTestApp({ bootstrap: false, schemas: SCHEMAS, config: { authn: { http: { trustProxy: 1 } }, logger } });
      for (let i = 0; i < 2; i++) {
        const child = container.child({ isolateSingletons: true });
        child.register(EarlyRealIp).as(RealIp);
        await registerAuthnHttpV3(child);
        await child.resolve(ClientIp);
      }

      const warnings = container.get(MemoryTarget)!.getRecords().map((r) => String(r.Variables.message));
      expect(warnings).to.have.length(1);
      expect(warnings[0]).to.contain('EarlyRealIp').and.contain('before');
    });
  });
});
