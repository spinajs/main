import 'mocha';
import { expect } from 'chai';
import { AUTHN_CONFIGURATION_SCHEMA, IdentityLinkStore, MemoryNonceStore, NonceStore } from '@spinajs/authn';
import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import type { Class, IContainer } from '@spinajs/di';
import { InvalidOption } from '@spinajs/exceptions';

import { AUTHN_OIDC_CONFIGURATION_SCHEMA } from '../src/options/schema.js';
import { OidcProviders } from '../src/providers.js';
import { FAKE_CLIENT_ID, FAKE_CLIENT_SECRET, FAKE_ISSUER } from './support/fake-idp.js';

const CORP = { issuer: FAKE_ISSUER, clientId: FAKE_CLIENT_ID, clientSecret: { secret: FAKE_CLIENT_SECRET } };

class NoLinks extends IdentityLinkStore {
  public find(): Promise<null> {
    return Promise.resolve(null);
  }
  public list(): Promise<[]> {
    return Promise.resolve([]);
  }
  public link(): Promise<never> {
    return Promise.reject(new Error('unused'));
  }
  public unlink(): Promise<void> {
    return Promise.resolve();
  }
}

type Registration = (container: IContainer) => void;
const nonceStore: Registration = (c) => c.register(MemoryNonceStore).as(NonceStore);
const linkStore: Registration = (c) => c.register(NoLinks).as(IdentityLinkStore);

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

describe('authn-oidc: the boot check of the stores', () => {
  const opened: IContainer[] = [];
  // Other suites of this process register them in the root.
  let nonceStores: Class<NonceStore>[] = [];
  let linkStores: Class<IdentityLinkStore>[] = [];

  before(() => {
    nonceStores = [...(DI.getRegisteredTypes(NonceStore) ?? [])];
    nonceStores.forEach((t) => DI.unregister(NonceStore, t));
    linkStores = [...(DI.getRegisteredTypes(IdentityLinkStore) ?? [])];
    linkStores.forEach((t) => DI.unregister(IdentityLinkStore, t));
  });

  after(async () => {
    for (const child of opened) await child.dispose();
    nonceStores.forEach((t) => DI.register(t).as(NonceStore));
    linkStores.forEach((t) => DI.register(t).as(IdentityLinkStore));
  });

  async function boot(providers: Record<string, unknown>, ...stores: Registration[]): Promise<OidcProviders> {
    const child = DI.RootContainer.child();
    opened.push(child);
    for (const schema of [AUTHN_CONFIGURATION_SCHEMA, AUTHN_OIDC_CONFIGURATION_SCHEMA]) child.register(schema).asValue('__configurationSchema__');
    child.register(configurationOf(providers)).as(Configuration);
    stores.forEach((register) => register(child));
    await child.resolve(Configuration);
    return child.resolve(OidcProviders);
  }

  async function refusal(...stores: Registration[]): Promise<string> {
    const error = await boot({ corp: CORP }, ...stores).then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(error).to.be.instanceOf(InvalidOption);
    return (error as InvalidOption).message;
  }

  it('refuses a configured provider without a NonceStore, and names what to register', async () => {
    expect(await refusal(linkStore)).to.include('authn.oidc.providers.corp').and.to.include('NonceStore').and.to.include('@spinajs/authn-orm');
  });

  it('refuses a configured provider without an IdentityLinkStore, and names what to register', async () => {
    expect(await refusal(nonceStore)).to.include('authn.oidc.providers.corp').and.to.include('IdentityLinkStore').and.to.include('@spinajs/authn-orm');
  });

  it('boots with both registered', async () => {
    const providers = await boot({ corp: CORP }, nonceStore, linkStore);
    expect([...providers.strategies().keys()]).to.deep.eq(['corp']);
  });

  it('boots with a NonceStore bound as a value', async () => {
    const providers = await boot({ corp: CORP }, linkStore, (c) => c.register(new MemoryNonceStore()).asValue('NonceStore'));
    expect([...providers.strategies().keys()]).to.deep.eq(['corp']);
  });

  it('boots with an IdentityLinkStore bound as a value', async () => {
    const providers = await boot({ corp: CORP }, nonceStore, (c) => c.register(new NoLinks()).asValue('IdentityLinkStore'));
    expect([...providers.strategies().keys()]).to.deep.eq(['corp']);
  });

  it('boots without them when no provider is configured', async () => {
    expect((await boot({})).strategies().size).to.eq(0);
  });
});
