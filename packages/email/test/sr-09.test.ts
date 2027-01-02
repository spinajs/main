import 'mocha';
import { expect } from 'chai';
import * as sinon from 'sinon';
import { DI } from '@spinajs/di';
import { Log } from '@spinajs/log';
import { AuthnEventListener, AuthnThrottle, IdentityStore, PasswordCredentialStore, SecretStore, SessionIssuer } from '@spinajs/authn/contracts';
import type { AuthnContext } from '@spinajs/authn/contracts';
import { DEFAULT_THROTTLE, FakeBackoffThrottle, FakeIdentityStore, MemoryPasswordCredentialStore, MemorySecretStore, MemorySessionIssuer, RecordingEventListener } from '@spinajs/authn-testing';
import { AuthnMailRequests, LocalPasswordResetService, PasswordMailer } from '@spinajs/authn-local';
import type { PasswordMail } from '@spinajs/authn-local';
import { createTestApp, disposeTestApps } from '@spinajs/testing';

import { EmailPasswordMailer, EmailSend, EmailSent, IEmail, IPasswordMail } from '../src/index.js';
import { capturingEmailService, dump, holds, recordPerf } from './capture.js';

const LOGIN = 'alice@example.com';
const RESET_URL = 'https://app.example.com/password-reset';
const ctx = (): AuthnContext => ({ now: new Date(), purpose: 'request', ip: '198.51.100.4', userAgent: 'mocha' });

// Compile-time only: fails when IPasswordMail or EmailPasswordMailer drifts from authn-local's contract, which this package
// never imports at runtime. `as()` accepts any class, so the assignments carry the check.
const contract = (mail: PasswordMail, local: IPasswordMail, mailer: EmailPasswordMailer) => {
  const asLocal: IPasswordMail = mail;
  const asContract: PasswordMail = local;
  const asMailer: PasswordMailer = mailer;
  const send: (m: PasswordMail) => Promise<void> = (m) => mailer.send(m);
  DI.register(EmailPasswordMailer).as(PasswordMailer);
  return [asLocal, asContract, asMailer, send];
};
void contract;

async function setup() {
  const email = capturingEmailService();
  const identities = new FakeIdentityStore();
  const events = new RecordingEventListener();
  const app = await createTestApp({
    scope: 'child',
    bootstrap: false,
    config: { authn: { local: { reset: { url: RESET_URL } } } },
    register: (c) => {
      c.register(() => identities).as(IdentityStore);
      c.register(MemoryPasswordCredentialStore).as(PasswordCredentialStore);
      c.register(MemorySessionIssuer).as(SessionIssuer);
      c.register(() => new FakeBackoffThrottle(DEFAULT_THROTTLE)).as(AuthnThrottle);
      c.register(MemorySecretStore).as(SecretStore);
      c.register(() => new EmailPasswordMailer({ email: email.service, options: { connection: 'test' } })).as(PasswordMailer);
      c.register(() => events).as(AuthnEventListener);
    },
  });
  const resets = await app.resolve(LocalPasswordResetService);
  const mails = await app.resolve(AuthnMailRequests);
  const warn = sinon.spy(DI.resolve(Log, ['authn-local']), 'warn');
  const alice = identities.add({ login: LOGIN, email: LOGIN, name: 'Alice' });
  const dave = identities.add({ login: 'dave@example.com', email: 'dave@example.com', name: 'Dave', status: { active: false, invitePending: true } });
  return { ...email, resets, mails, events, warn, alice, dave };
}

function expectNothingHolds(text: string, secrets: string[]) {
  for (const s of secrets) {
    expect(holds(text, s), 'leaked a secret').to.equal(false);
  }
}

describe('SR-09 password mails through @spinajs/email', function () {
  recordPerf();
  afterEach(disposeTestApps);

  this.timeout(60_000);

  it('SR-09 queued mail holds no secret: the secret reaches only the transport, never the queue, the email log or an error', async () => {
    const x = await setup();

    await x.resets.invite(x.dave, ctx());
    expect(await x.resets.requestReset(LOGIN, ctx())).to.deep.equal({ status: 'accepted' });
    await x.mails.drain();

    expect(x.sender.Captured.map((m) => m.tag)).to.deep.equal(['authn-password-invite', 'authn-password-reset']);
    const secrets = x.sender.Captured.map((m: IEmail) => m.model.Token as string);
    for (const [i, m] of x.sender.Captured.entries()) {
      expect(secrets[i]).to.be.a('string').and.not.equal('');
      expect(m.model.ResetUrl).to.contain(encodeURIComponent(secrets[i]));
    }

    expect(
      x.emitted.some((e) => e instanceof EmailSend),
      'nothing is queued as a job',
    ).to.equal(false);
    expect(x.emitted.every((e) => e instanceof EmailSent)).to.equal(true);
    expectNothingHolds(dump(x.emitted), secrets);
    expectNothingHolds(dump([x.logged, x.perf]), secrets);
    expectNothingHolds(dump([x.warn.args, x.events.all()]), secrets);
  });

  it('SR-09 a transport error holding the secret leaves it in no log, event or thrown error, and never reaches the caller', async () => {
    const x = await setup();
    x.sender.fail = (m: IEmail) => new Error(`550 rejected ${m.model.ResetUrl} token ${m.model.Token}`, { cause: new Error(m.model.Token) });

    const thrown = await x.resets.invite(x.dave, ctx()).then(
      () => null,
      (e: unknown) => e,
    );
    await x.resets.requestReset(LOGIN, ctx());
    await x.mails.drain();

    expect(thrown, 'invite returns before the mail is sent').to.equal(null);
    expect(x.sender.Captured).to.have.length(2);
    expect(x.warn.args, 'each failed delivery is logged by its error name').to.have.length(2);
    const secrets = x.sender.Captured.map((m: IEmail) => m.model.Token as string);
    expect(x.perf.filter((m) => m.error !== undefined)).to.have.length(2);
    expectNothingHolds(dump(thrown), secrets);
    expectNothingHolds(dump(x.emitted), secrets);
    expectNothingHolds(dump([x.logged, x.perf]), secrets);
    expectNothingHolds(dump([x.warn.args, x.events.all()]), secrets);
    expect(x.emitted).to.have.length(0);
  });
});
