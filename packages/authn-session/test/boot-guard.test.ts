import { expect } from 'chai';
import { randomBytes } from 'node:crypto';
import { FrameworkConfiguration } from '@spinajs/configuration';
import { InvalidOption } from '@spinajs/exceptions';
import { AuthnService } from '@spinajs/authn';
import { AuthnEventListener, IdentityStore, PrincipalFactory } from '@spinajs/authn/contracts';
import { FakeIdentityStore, RecordingEventListener, RecordingPrincipalFactory } from '@spinajs/authn-testing';
import { createTestApp, disposeTestApps } from '@spinajs/testing';

import { SessionProvider } from '../src/index.js';
import type { ISession } from '../src/index.js';

/** A store that is not process memory; its class carries no boot check, as DbSessionStore. */
class SharedTestStore extends SessionProvider {
  public async restore(): Promise<ISession | null> {
    return null;
  }

  public async save(): Promise<void> {}

  public async touch(): Promise<boolean> {
    return false;
  }

  public async delete(): Promise<boolean> {
    return false;
  }

  public async deleteBySubject(): Promise<number> {
    return 0;
  }

  public async listBySubject(): Promise<ISession[]> {
    return [];
  }

  public async deleteByExternalKey(): Promise<number> {
    return 0;
  }

  public async deleteByTenant(): Promise<number> {
    return 0;
  }

  public async truncate(): Promise<void> {}
}

const strong = (): string => randomBytes(32).toString('hex');

/** The real login service over `authn.session`, with fakes of the kit for its other neighbours. Without `env` the env names of the process count. */
async function bootAuthn(env: string | undefined, session: Record<string, unknown> = {}): Promise<void> {
  await disposeTestApps();
  const values = {
    http: { cookie: { secret: strong() } },
    authn: { strategies: [], session, mfa: { steps: [], encryptionKey: { secret: strong() } } },
    logger: { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'trace', target: 'Empty' }] },
  };
  class UnnamedEnvConfiguration extends FrameworkConfiguration {
    protected loadSources(): void {
      this.Sources = [];
    }

    protected onLoad(): unknown {
      return values;
    }
  }
  await createTestApp({
    bootstrap: false,
    ...(env === undefined ? { configuration: UnnamedEnvConfiguration } : { config: values, env }),
    register: (container) => {
      container.register(SharedTestStore).as(SessionProvider);
      container.register(FakeIdentityStore).as(IdentityStore);
      container.register(RecordingPrincipalFactory).as(PrincipalFactory);
      container.register(RecordingEventListener).as(AuthnEventListener);
    },
    resolve: [AuthnService],
  });
}

const refusal = (env: string | undefined, session?: Record<string, unknown>): Promise<unknown> =>
  bootAuthn(env, session).then(
    () => undefined,
    (err: unknown) => err,
  );

describe('the session store boot guard', function () {
  this.timeout(30000);

  afterEach(disposeTestApps);

  it('refuses MemorySessionStore in production, naming the flag and the durable store', async () => {
    const error = await refusal('production');
    expect(error).to.be.instanceOf(InvalidOption);
    expect((error as Error).message).to.include('authn.session.allowMemoryStore').and.include('session-provider-db');
  });

  it('refuses MemorySessionStore in an env that is neither development nor test', async () => {
    for (const env of ['staging', 'prod']) {
      expect(await refusal(env), env).to.be.instanceOf(InvalidOption);
    }
  });

  it('refuses MemorySessionStore when nothing names an env, although the configuration falls back to development', async () => {
    const saved = { APP_ENV: process.env.APP_ENV, NODE_ENV: process.env.NODE_ENV };
    delete process.env.APP_ENV;
    delete process.env.NODE_ENV;
    try {
      expect(await refusal(undefined)).to.be.instanceOf(InvalidOption).with.property('message').that.includes('"unset"');
    } finally {
      for (const [name, value] of Object.entries(saved)) if (value !== undefined) process.env[name] = value;
    }
  });

  it('refuses MemorySessionStore in production when the flag is explicitly false', async () => {
    expect(await refusal('production', { allowMemoryStore: false })).to.be.instanceOf(InvalidOption);
  });

  it('boots MemorySessionStore in production with authn.session.allowMemoryStore', async () => {
    await bootAuthn('production', { allowMemoryStore: true });
  });

  it('boots MemorySessionStore in development and test without the flag', async () => {
    await bootAuthn('development');
    await bootAuthn('test');
  });

  it('boots a store that is not process memory in production', async () => {
    await bootAuthn('production', { service: SharedTestStore.name });
  });
});
