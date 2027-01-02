import { expect } from 'chai';
import { DI } from '@spinajs/di';
import { IdentityStore, PasswordCredentialStore } from '@spinajs/authn/contracts';
import type { AuthnContext } from '@spinajs/authn/contracts';
import { FakeIdentityStore, MemoryPasswordCredentialStore } from '@spinajs/authn-testing';
import { AuthnMailDelivery, AuthnMailDispatcher, PasswordMailer } from '@spinajs/authn-local';
import { AuthnMailJob, QueueAuthnMailDispatcher } from '@spinajs/authn-local/queue';
import { EmailPasswordMailer, EmailSend, EmailService } from '@spinajs/email';
import type { IEmail } from '@spinajs/email';
import type { IQueueMessage } from '@spinajs/queue';
import { disposeTestApps } from '@spinajs/testing';

import '../src/actions.js';
import { startAuthnLocal } from './support/authn-local.js';

class RecordingEmailService extends EmailService {
  public readonly Sent: IEmail[] = [];
  public deferred = 0;
  public async send(email: IEmail): Promise<void> {
    this.Sent.push(email);
  }
  public async sendDeferred(): Promise<EmailSend> {
    this.deferred++;
    throw new Error('an authn mail must never be deferred');
  }
  public async processDeferredEmails(): Promise<void> {
    /* noop */
  }
}

describe('authn mail wiring (MAIL-1, D12)', function () {
  this.timeout(60_000);

  afterEach(disposeTestApps);

  it('the actions register the queue, the default delivery', () => {
    expect(DI.RootContainer.getRegisteredNames(AuthnMailDispatcher)).to.include(QueueAuthnMailDispatcher.name);
  });

  it('a queued mail runs AuthnMailJob -> AuthnMailDelivery.deliver -> EmailPasswordMailer -> EmailService.send, never sendDeferred', async () => {
    const email = new RecordingEmailService();
    const emitted: IQueueMessage[] = [];
    const identities = new FakeIdentityStore();
    const capturing = () => new QueueAuthnMailDispatcher({ emit: async (m: IQueueMessage) => (emitted.push(m), undefined) });
    const { app, resets, mails } = await startAuthnLocal({
      local: { mail: { delivery: capturing.name } },
      register: (c) => {
        c.register(() => identities).as(IdentityStore);
        c.register(MemoryPasswordCredentialStore).as(PasswordCredentialStore);
        c.register(() => new EmailPasswordMailer({ email, options: { connection: 'test' } })).as(PasswordMailer);
        c.register(capturing).as(AuthnMailDispatcher);
      },
    });
    // No 'user' ref, so users' event listener looks it up in no database.
    identities.add({ type: 'account', login: 'queued@spinajs.pl', email: 'queued@spinajs.pl' });
    const ctx: AuthnContext = { now: new Date(), purpose: 'request', ip: '198.51.100.4' };

    await resets.requestReset('queued@spinajs.pl', ctx);
    await mails.drain();
    expect(emitted).to.have.length(1);
    expect(email.Sent).to.have.length(0);

    const delivery = await app.resolve(AuthnMailDelivery);
    const factory = () => delivery;
    DI.register(factory).as(AuthnMailDelivery);
    DI.uncache(AuthnMailDelivery);
    try {
      const job = new AuthnMailJob();
      job.hydrate(JSON.parse(JSON.stringify(emitted[0])));
      expect(await job.execute()).to.deep.equal({ result: true });
    } finally {
      // By identity: unregister(factory) alone drops a factory under every other token too.
      DI.unregister(AuthnMailDelivery, factory);
      DI.uncache(AuthnMailDelivery);
    }

    expect(email.deferred).to.equal(0);
    expect(email.Sent).to.have.length(1);
    const [mail] = email.Sent;
    expect(mail.to).to.deep.equal(['queued@spinajs.pl']);
    expect(mail.text).to.equal(undefined);
    expect(String((mail.template as { file: string }).file)).to.match(/\.mjml$/);
    const token = String((mail.model as { Token: unknown }).Token);
    expect(mail.redact).to.include(token);
    expect(JSON.stringify(emitted)).to.not.contain(token);
  });
});
