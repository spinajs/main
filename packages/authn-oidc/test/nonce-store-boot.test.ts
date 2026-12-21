import 'mocha';
import { expect } from 'chai';
import { AUTHN_CONFIGURATION_SCHEMA, MemoryNonceStore, NonceStore } from '@spinajs/authn';
import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import type { Class, IContainer } from '@spinajs/di';
import { InvalidOption } from '@spinajs/exceptions';

import { AUTHN_OIDC_CONFIGURATION_SCHEMA } from '../src/options/schema.js';
import { OidcProviders } from '../src/providers.js';
import { FAKE_CLIENT_ID, FAKE_CLIENT_SECRET, FAKE_ISSUER } from './support/fake-idp.js';

const CORP = { issuer: FAKE_ISSUER, clientId: FAKE_CLIENT_ID, clientSecret: { secret: FAKE_CLIENT_SECRET } };

function configurationOf(providers: Record<string, unknown>): Class<Configuration> {
  return class NonceBootConfiguration extends FrameworkConfiguration {
    constructor() {
      super();
      this.Env = 'test';
    }

    protected loadSources(): void {
      this.Sources = [];
    }

    protected onLoad(): unknown {
      return structuredClone({ authn: { oidc: { providers } } });
    }
  };
}

describe('authn-oidc: the boot check of NonceStore', () => {
  const opened: IContainer[] = [];
  // Other suites of this process register one in the root.
  let inherited: Class<NonceStore>[] = [];

  before(() => {
    inherited = [...(DI.getRegisteredTypes(NonceStore) ?? [])];
    inherited.forEach((t) => DI.unregister(NonceStore, t));
  });

  after(async () => {
    for (const child of opened) await child.dispose();
    inherited.forEach((t) => DI.register(t).as(NonceStore));
  });

  async function boot(providers: Record<string, unknown>, registerStore?: (container: IContainer) => void): Promise<OidcProviders> {
    const child = DI.RootContainer.child();
    opened.push(child);
    for (const schema of [AUTHN_CONFIGURATION_SCHEMA, AUTHN_OIDC_CONFIGURATION_SCHEMA]) child.register(schema).asValue('__configurationSchema__');
    child.register(configurationOf(providers)).as(Configuration);
    registerStore?.(child);
    await child.resolve(Configuration);
    return child.resolve(OidcProviders);
  }

  it('refuses a configured provider without one, and names what to register', async () => {
    const error = await boot({ corp: CORP }).then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(error).to.be.instanceOf(InvalidOption);
    expect((error as InvalidOption).message).to.include('authn.oidc.providers.corp').and.to.include('NonceStore').and.to.include('@spinajs/authn-orm');
  });

  it('boots with a registered one', async () => {
    const providers = await boot({ corp: CORP }, (c) => c.register(MemoryNonceStore).as(NonceStore));
    expect([...providers.strategies().keys()]).to.deep.eq(['corp']);
  });

  it('boots with one bound as a value', async () => {
    const providers = await boot({ corp: CORP }, (c) => c.register(new MemoryNonceStore()).asValue('NonceStore'));
    expect([...providers.strategies().keys()]).to.deep.eq(['corp']);
  });

  it('boots without one when no provider is configured', async () => {
    expect((await boot({})).strategies().size).to.eq(0);
  });
});
