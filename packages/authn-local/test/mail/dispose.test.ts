import 'mocha';
import { expect } from 'chai';
import { mock } from 'node:test';
import { AUTHN_CONFIGURATION_SCHEMA } from '@spinajs/authn/schemas';
import { AuthnThrottle, IdentityStore, PasswordCredentialStore, PasswordService, SecretStore, SessionIssuer } from '@spinajs/authn/contracts';
import { DEFAULT_THROTTLE, FakeBackoffThrottle, FakeIdentityStore, MemoryPasswordCredentialStore, MemorySecretStore, MemorySessionIssuer } from '@spinajs/authn-testing';
import { createTestApp, disposeTestApps } from '@spinajs/testing';

import '../../src/service.js';
import { PasswordMailer } from '../../src/mailer.js';
import type { PasswordMail } from '../../src/mailer.js';
import { AUTHN_LOCAL_CONFIGURATION_SCHEMA } from '../../src/schema.js';
import { LOGIN, RecordingMailer, ctx, setup } from './support.js';

class DisposeThrottle extends FakeBackoffThrottle {
  constructor() {
    super(DEFAULT_THROTTLE);
  }
}

type Started = Awaited<ReturnType<typeof setup>>;

class SlowMailer extends RecordingMailer {
  public async send(mail: PasswordMail): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve, 20));
    await super.send(mail);
  }
}

describe('authn mails on their way at a shutdown', function () {
  this.timeout(60_000);
  afterEach(disposeTestApps);

  it('disposing the container waits until a requested reset mail is sent', async () => {
    const app = await createTestApp({
      scope: 'child',
      bootstrap: false,
      schemas: [AUTHN_CONFIGURATION_SCHEMA, AUTHN_LOCAL_CONFIGURATION_SCHEMA],
      config: { authn: { local: {} } },
      register: (c) => {
        c.register(FakeIdentityStore).as(IdentityStore);
        c.register(MemoryPasswordCredentialStore).as(PasswordCredentialStore);
        c.register(MemorySecretStore).as(SecretStore);
        c.register(DisposeThrottle).as(AuthnThrottle);
        c.register(MemorySessionIssuer).as(SessionIssuer);
        c.register(SlowMailer).as(PasswordMailer);
      },
    });
    ((await app.resolve(IdentityStore)) as FakeIdentityStore).add({ login: LOGIN, email: LOGIN });
    const mailer = (await app.resolve(PasswordMailer)) as SlowMailer;
    const service = await app.resolve(PasswordService);

    expect(await service.requestReset(LOGIN, ctx())).to.deep.equal({ status: 'accepted' });
    await app.dispose();
    expect(mailer.mails.map((m) => m.purpose)).to.deep.equal(['reset']);
  });

  for (const [what, start] of [
    ['a mail on its way', async (x: Started, stuck: Promise<void>) => {
      x.mailer.send = () => stuck;
      await x.mails.request(x.alice, 'reset', 3600);
      return x.mails;
    }],
    ['a deferred lookup', async (x: Started, stuck: Promise<void>) => {
      x.identities.findByLogin = () => stuck.then(() => null);
      await x.service.requestReset(LOGIN, ctx());
      return x.service;
    }],
  ] as const) {
    it(`gives up on ${what} after 10 seconds and logs that mails may be lost`, async () => {
      let release!: () => void;
      const stuck = new Promise<void>((resolve) => (release = resolve));
      const x = await setup();
      const waiting = await start(x, stuck);

      mock.timers.enable({ apis: ['setTimeout'] });
      try {
        let disposed = false;
        const stopping = waiting.dispose().then(() => (disposed = true));
        mock.timers.tick(9_999);
        await new Promise((resolve) => setImmediate(resolve));
        expect(disposed).to.equal(false);
        mock.timers.tick(1);
        await stopping;
      } finally {
        mock.timers.reset();
        release();
      }
      expect(x.warnings.join()).to.contain('may be lost');
    });
  }
});
