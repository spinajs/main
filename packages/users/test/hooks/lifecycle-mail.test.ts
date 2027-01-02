import { DI } from '@spinajs/di';
import { expect } from 'chai';
import * as sinon from 'sinon';
import { Configuration } from '@spinajs/configuration';
import { DefaultQueueService } from '@spinajs/queue';
import { EmailSend } from '@spinajs/email';
import { renderTemplate } from '@spinajs/log';
import { ActionHook } from '@spinajs/hooks';
import { AddressVerificationService } from '@spinajs/authn/contracts';
import type { ActionName, AfterContext } from '@spinajs/hooks';

import { User, UserLifecycleMailHook } from '../../src/index.js';
import { activate, ban, create, deactivate, deleteUser, expirePassword, notifyPasswordWillExpire, requestEmailChange, restoreUser, unban, updateUser } from '../../src/actions.js';
import { setPastSchema } from '../support/set-past-schema.js';
import { bootUsersDb, registerUsersTestHost, releaseUsersHost, storedUser } from '../support/users-db.js';
import { freshHooks } from './support.js';

const PASSWORD = 'passw0rd123';

type Mail = EmailSend & { to: string[]; template: string; subject: string; tag: string; model: Record<string, unknown> };

describe('UserLifecycleMailHook (HOOK-4, R1)', function () {
  this.timeout(30000);

  let emit: sinon.SinonStub;
  const mails = () => emit.args.map((a) => a[0] as unknown).filter((e): e is Mail => e instanceof EmailSend);

  before(() => {
    registerUsersTestHost();
  });

  beforeEach(async () => {
    await bootUsersDb();
    emit = sinon.stub(DefaultQueueService.prototype, 'emit').resolves(undefined);
  });

  afterEach(() => {
    sinon.restore();
    releaseUsersHost();
    DI.clearCache();
  });

  async function made(login: string, password: string | undefined = PASSWORD): Promise<User> {
    const { User: u } = await create({ Email: `${login}@spinajs.pl`, Login: login, ...(password ? { Password: password } : {}) });
    emit.resetHistory();
    return storedUser(u.Uuid);
  }

  /** The mail as users.email.<name> describes it: today's template, subject, tag and recipient, the user in its model. */
  function expectMail(mail: Mail | undefined, name: string, u: User): void {
    const cfg = DI.get(Configuration)!.get<{ template: string; subject: string }>(`users.email.${name}`);
    expect(mail, `the ${name} mail`).to.exist;
    expect(mail!.tag).to.eq(`rbac-user-${name}`);
    expect(mail!.template).to.eq(cfg.template);
    expect(mail!.subject).to.eq(cfg.subject);
    expect(mail!.to).to.deep.eq([u.Email]);
    expect(mail!.model).to.include({ Uuid: u.Uuid, Email: u.Email, Login: u.Login });
    expect(mail!.model).to.not.have.property('Password');
  }

  it('is a registered ActionHook', async () => {
    const hooks = await DI.resolve(Array.ofType(ActionHook));
    expect(hooks.some((h) => h instanceof UserLifecycleMailHook)).to.eq(true);
  });

  it('create with a password sends one created mail', async () => {
    const { User: u } = await create({ Email: 'mail-created@spinajs.pl', Login: 'mail-created', Password: PASSWORD });

    expect(mails()).to.have.lengthOf(1);
    expectMail(mails()[0], 'created', u);
  });

  it('create without a password (the invite path) sends no created mail', async () => {
    await create({ Email: 'mail-invited@spinajs.pl', Login: 'mail-invited' });

    expect(mails()).to.deep.eq([]);
  });

  for (const [name, act, prepare] of [
    ['activated', (u: User) => activate(u), undefined],
    ['deactivated', (u: User) => deactivate(u), (u: User) => activate(u)],
    ['banned', (u: User) => ban(u, 'spam', 60), undefined],
    ['unbanned', (u: User) => unban(u), (u: User) => ban(u, 'spam', 60)],
    ['deleted', (u: User) => deleteUser(u), undefined],
    ['restored', (u: User) => restoreUser(u), (u: User) => deleteUser(u)],
    ['passwordExpired', (u: User) => expirePassword(u), undefined],
  ] as const) {
    it(`sends one ${name} mail, with the template and model of the users.email.${name} entry`, async () => {
      let u = await made(`mail-${name.toLowerCase()}`);
      if (prepare) {
        await prepare(u);
        u = await storedUser(u.Uuid);
        emit.resetHistory();
      }

      await act(u);

      expect(mails().map((m) => m.tag)).to.deep.eq([`rbac-user-${name}`]);
      expectMail(mails()[0], name, u);
    });
  }

  it('the banned mail carries the attachments users.email.banned names', async () => {
    const u = await made('mail-attached');

    await ban(u, 'spam', 60);

    expect((mails()[0] as unknown as { attachements: unknown }).attachements).to.deep.eq([{ provider: 'fs', path: '/tmp/logo.png', name: 'logo.png', cid: 'logo' }]);
  });

  it('an updateUser that changes Email mails emailChanged to the old address, with both addresses in the model', async () => {
    const u = await made('mail-mover');
    await updateUser(u, { Email: 'mail-mover-new@spinajs.pl' });

    expect(mails()).to.have.lengthOf(1);
    const [sent] = mails();
    expect(sent.tag).to.eq('rbac-user-emailChanged');
    expect(sent.to).to.deep.eq(['mail-mover@spinajs.pl']);
    expect(sent.model).to.include({ OldEmail: 'mail-mover@spinajs.pl', NewEmail: 'mail-mover-new@spinajs.pl' });
    expect(sent.model).to.not.have.property('Password');
  });

  it('an updateUser of a user whose Email the caller assigned before the call mails the address the row held', async () => {
    const u = await made('mail-assigned');
    u.Email = 'mail-assigned-new@spinajs.pl';
    await updateUser(u);

    expect(mails().map((m) => m.to)).to.deep.eq([['mail-assigned@spinajs.pl']]);
  });

  for (const [title, taken] of [
    ['a free address', false],
    ['a taken address, so the mail does not tell them apart', true],
  ] as const) {
    it(`requestEmailChange mails emailChangeRequested to the current address, for ${title}`, async () => {
      const u = await made('mail-asker');
      const wanted = 'mail-wanted@spinajs.pl';
      if (taken) await made('mail-wanted');

      await requestEmailChange(u, wanted);

      expect(mails()).to.have.lengthOf(1);
      expectMail(mails()[0], 'emailChangeRequested', u);
      expect(mails()[0].model).to.include({ NewEmail: wanted });
    });
  }

  it('a throttled requestEmailChange mails nothing', async () => {
    const u = await made('mail-throttled');
    const verification = await DI.resolve<AddressVerificationService>(AddressVerificationService);
    sinon.stub(verification, 'requestAddressChange').resolves({ status: 'throttled', retryAfterSeconds: 60 });

    await requestEmailChange(u, 'mail-throttled-new@spinajs.pl');

    expect(mails()).to.deep.eq([]);
  });

  it('an updateUser that keeps Email mails nothing', async () => {
    const u = await made('mail-stayer');
    await updateUser(u, { Login: 'mail-stayer-2' });

    expect(mails()).to.deep.eq([]);
  });

  it('a subclass that overrides send(user, mail) still mails emailChanged to the old address', async () => {
    class TwoArgumentSend extends UserLifecycleMailHook {
      protected async send(u: User, mail: Parameters<UserLifecycleMailHook['send']>[1]): Promise<void> {
        await super.send(u, mail);
      }
    }
    const u = await made('mail-subclass');
    DI.unregister(UserLifecycleMailHook);
    DI.register(TwoArgumentSend).as(ActionHook);
    freshHooks();
    try {
      await updateUser(u, { Email: 'mail-subclass-new@spinajs.pl' });

      expect(mails().map((m) => [m.tag, m.to])).to.deep.eq([['rbac-user-emailChanged', ['mail-subclass@spinajs.pl']]]);
    } finally {
      DI.unregister(TwoArgumentSend);
      DI.register(UserLifecycleMailHook).as(ActionHook);
      freshHooks();
    }
  });

  it('activating an active account sends nothing', async () => {
    const u = await made('mail-already-active');
    await activate(u);
    emit.resetHistory();

    await activate(await storedUser(u.Uuid));

    expect(mails()).to.deep.eq([]);
  });

  it('notifyPasswordWillExpire still sends its own mail', async () => {
    const u = await made('mail-will-expire');

    await notifyPasswordWillExpire(u);

    expect(mails().map((m) => m.tag)).to.deep.eq(['rbac-user-passwordWillExpire']);
  });

  it('with users.email.banned unset, ban succeeds and the failure is logged by its class', async () => {
    const u = await made('mail-unset');
    setPastSchema(DI.get(Configuration)!, 'users.email.banned', undefined);
    const hook = (await DI.resolve(UserLifecycleMailHook)) as unknown as { Log: { warn: (fields: Record<string, unknown>, template: string) => void } };
    const warn = sinon.stub(hook.Log, 'warn');

    const banned = await ban(u, 'spam', 60);

    expect(banned.IsBanned).to.eq(true);
    expect((await storedUser(u.Uuid)).IsBanned).to.eq(true);
    expect(mails()).to.deep.eq([]);
    expect(warn.callCount).to.eq(1);
    const [fields, template] = warn.args[0];
    const logged = renderTemplate(template, fields);
    expect(logged).to.contain('banned');
    expect(logged).to.contain('users.ban');
    expect(logged).to.contain('EmailTemplateNotConfigured');
  });

  it('a mail that cannot be queued does not fail the action', async () => {
    const u = await made('mail-queue-down');
    // Only the mail: the user events of the action are not the hook's.
    emit.callsFake(async (e: unknown) => {
      if (e instanceof EmailSend) throw new Error('queue down');
    });

    await deactivate(u);

    expect(Boolean((await storedUser(u.Uuid)).IsActive)).to.eq(false);
  });

  it('a recipient that no longer exists is logged by its ids, and nothing is sent', async () => {
    const hook = (await DI.resolve(UserLifecycleMailHook)) as unknown as { Log: { warn: (fields: Record<string, unknown>, template: string) => void } } & UserLifecycleMailHook;
    const warn = sinon.stub(hook.Log, 'warn');
    const user = { Uuid: '00000000-0000-4000-8000-000000000000', Email: 'gone@spinajs.pl', Login: 'gone', IsActive: true };

    await hook.after({ action: 'users.ban', input: { user, reason: 'x', duration: 1 }, output: user, bag: new Map(), depth: 1 } as unknown as AfterContext<ActionName>);

    expect(mails()).to.deep.eq([]);
    expect(warn.callCount).to.eq(1);
    const [fields, template] = warn.args[0] as unknown as [Record<string, unknown>, string];
    const logged = renderTemplate(template, fields);
    expect(logged).to.contain('users.ban');
    expect(logged).to.contain(user.Uuid);
    expect(logged).to.not.contain(user.Email);
  });

  it('DI.unregister(UserLifecycleMailHook) before Hooks resolves sends nothing', async () => {
    const u = await made('mail-unregistered');
    DI.unregister(UserLifecycleMailHook);
    freshHooks();
    try {
      await ban(u, 'spam', 60);
      await unban(await storedUser(u.Uuid));
      await create({ Email: 'mail-unregistered-2@spinajs.pl', Login: 'mail-unregistered-2', Password: PASSWORD });

      expect(mails()).to.deep.eq([]);
    } finally {
      DI.register(UserLifecycleMailHook).as(ActionHook);
      freshHooks();
    }
  });
});
