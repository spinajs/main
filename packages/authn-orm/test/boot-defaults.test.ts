import { AuthnService, AuthnThrottle, IdentityStore, MemoryAuthnThrottle, PrincipalFactory, SessionIssuer } from '@spinajs/authn';
import { FrameworkConfiguration } from '@spinajs/configuration';
import { FakeIdentityStore, MemorySessionIssuer, RecordingPrincipalFactory } from '@spinajs/authn-testing';
import { createTestApp } from '@spinajs/testing';
import type { TestApp } from '@spinajs/testing';
import { expect } from 'chai';
import 'mocha';

import { DbAuthnThrottle } from '../src/index.js';

/** The app's own config adds nothing about the throttle; every package config is loaded the way an app loads it. */
class StandardAppConfiguration extends FrameworkConfiguration {
  constructor() {
    super();
    this.Env = 'test';
  }

  protected onLoad(): unknown {
    return { authn: { strategies: [] } };
  }
}

describe('authn-orm with no throttle config (K6)', function () {
  this.timeout(60_000);

  let app: TestApp | undefined;

  afterEach(async () => {
    await app?.dispose();
  });

  it('boots the core with both throttles registered and no throttle config of the app, on DbAuthnThrottle', async () => {
    app = await createTestApp({
      scope: 'child',
      configuration: StandardAppConfiguration,
      register: (container) => {
        container.register(FakeIdentityStore).as(IdentityStore);
        container.register(RecordingPrincipalFactory).as(PrincipalFactory);
        container.register(MemorySessionIssuer).as(SessionIssuer);
      },
    });
    expect(app.container.getRegisteredTypes(Array.chainOf(AuthnThrottle))).to.include.members([MemoryAuthnThrottle, DbAuthnThrottle]);
    expect(app.config.get('authn.throttle.service'), 'no package ships it').to.eq(undefined);
    expect(app.config.get('authn.audit.listenerTimeoutMs'), 'the package configs are loaded').to.eq(2000);

    const service = await app.resolve(AuthnService);
    const throttle = (service as unknown as { Throttle: unknown }).Throttle;
    expect(throttle).to.be.instanceOf(DbAuthnThrottle);
    expect(throttle).to.not.be.instanceOf(MemoryAuthnThrottle);
  });
});
