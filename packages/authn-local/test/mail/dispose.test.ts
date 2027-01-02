import 'mocha';
import { expect } from 'chai';
import { mock } from 'node:test';
import { AUTHN_CONFIGURATION_SCHEMA } from '@spinajs/authn/schemas';
import { AuthnThrottle, EmailCodeService, IdentityStore, PasswordCredentialStore, PasswordResetService, SecretStore, SessionIssuer } from '@spinajs/authn/contracts';
import { DEFAULT_THROTTLE, FakeBackoffThrottle, FakeIdentityStore, MemoryPasswordCredentialStore, MemorySecretStore, MemorySessionIssuer } from '@spinajs/authn-testing';
import { createTestApp, disposeTestApps } from '@spinajs/testing';

import { LocalEmailCodeService } from '../../src/email-code/service.js';
import { PasswordMailer } from '../../src/mailer.js';
import type { PasswordMail } from '../../src/mailer.js';
import { AuthnMailRequests } from '../../src/mail/requests.js';
import { AUTHN_LOCAL_CONFIGURATION_SCHEMA } from '../../src/schema.js';
import { LocalPasswordResetService } from '../../src/password-reset.js';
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
      config: { authn: { local: { mail: { delivery: 'InlineAuthnMailDispatcher' } } } },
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
    const resets = await app.resolve(PasswordResetService);

    expect(await resets.requestReset(LOGIN, ctx())).to.deep.equal({ status: 'accepted' });
    await app.dispose();
    expect(mailer.mails.map((m) => m.purpose)).to.deep.equal(['reset']);
  });

  it('a child container with its own stores and mailer mails from them, and waits for those mails when it is disposed', async () => {
    const root = await setup();
    const child = root.app.container.child();
    const identities = new FakeIdentityStore();
    const secrets = new MemorySecretStore();
    const mailer = new SlowMailer();
    child.register(() => identities).as(IdentityStore);
    child.register(() => secrets).as(SecretStore);
    child.register(() => mailer).as(PasswordMailer);
    child.register(LocalPasswordResetService).as(PasswordResetService);
    child.register(LocalEmailCodeService).as(EmailCodeService);
    const id = identities.add({ login: 'tenant@example.com', email: 'tenant@example.com' });

    const resets = await child.resolve(PasswordResetService);
    await resets.requestReset('tenant@example.com', ctx());
    await (await child.resolve(EmailCodeService)).requestCode('tenant@example.com', ctx({ ip: '203.0.113.77' }));
    expect(await child.resolve(AuthnMailRequests)).to.not.equal(root.mails);
    await child.dispose();

    expect(mailer.mails.map((m) => [m.purpose, m.identity]).sort()).to.deep.equal([['code', id], ['reset', id]]);
    expect(secrets.rows().length).to.be.greaterThan(0);
    expect([root.mailer.mails.length, root.secrets.rows().length]).to.deep.equal([0, 0]);
  });

  const mail = async (x: Started, stuck: Promise<void>) => {
    x.mailer.send = () => stuck;
    await x.mails.request(x.alice, 'reset', 3600);
  };
  const lookup = async (x: Started, stuck: Promise<void>) => {
    x.identities.findByLogin = () => stuck.then(() => null);
    await x.resets.requestReset(LOGIN, ctx());
  };

  for (const [what, hang] of [
    ['a mail on its way', [mail]],
    ['a deferred lookup', [lookup]],
    ['a mail and a lookup together', [mail, lookup]],
  ] as const) {
    it(`gives up on ${what} after 10 seconds and logs that mails may be lost`, async () => {
      let release!: () => void;
      const stuck = new Promise<void>((resolve) => (release = resolve));
      const x = await setup();
      for (const start of hang) await start(x, stuck);

      mock.timers.enable({ apis: ['setTimeout'] });
      try {
        let disposed = false;
        const stopping = x.mails.dispose().then(() => (disposed = true));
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
