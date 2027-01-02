import { AuthnService, IdentityStore, PrincipalFactory, SessionIssuer } from '@spinajs/authn';
import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import type { Class, IContainer } from '@spinajs/di';
import { FakeIdentityStore, MemorySessionIssuer, RecordingPrincipalFactory } from '@spinajs/authn-testing';
import { expect } from 'chai';
import 'mocha';

import { DbThrottleStore } from '@spinajs/throttle/db';

import '../src/index.js';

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

function bind(child: IContainer, base: Class<unknown>, name: string, value: unknown): void {
  const factory = { [name]: () => value }[name];
  child.register(factory).as(base);
}

describe('authn-orm with no throttle config (K6)', function () {
  this.timeout(60_000);

  let child: IContainer | undefined;

  // As an app's bootstrap does; the config loader then imports the packages' lib/config files.

  afterEach(async () => {
    await child?.dispose();
    child = undefined;
  });

  it('boots the core with no throttle config of the app, counting in the database', async () => {
    child = DI.RootContainer.child();
    child.register(StandardAppConfiguration).as(Configuration);
    bind(child, IdentityStore, 'K6IdentityStore', new FakeIdentityStore());
    bind(child, PrincipalFactory, 'K6PrincipalFactory', new RecordingPrincipalFactory());
    bind(child, SessionIssuer, 'K6SessionIssuer', new MemorySessionIssuer());

    const configuration = await child.resolve(Configuration);
    expect(configuration.get('throttle.service'), 'no package ships it').to.eq(undefined);
    expect(configuration.get('authn.audit.listenerTimeoutMs'), 'the package configs are loaded').to.eq(2000);

    const service = (await child.resolve(AuthnService)) as AuthnService;
    const { Throttle } = service as unknown as { Throttle: { Store: unknown } };
    expect(Throttle.Store).to.be.instanceOf(DbThrottleStore);
  });
});
