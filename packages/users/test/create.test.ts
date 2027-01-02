import { DI } from '@spinajs/di';
import chaiAsPromised from 'chai-as-promised';
import * as chai from 'chai';
import { expect } from 'chai';
import * as sinon from 'sinon';
import { Configuration } from '@spinajs/configuration';
import { InvalidArgument, InvalidOption } from '@spinajs/exceptions';
import { DefaultQueueService } from '@spinajs/queue';
import { EmailSend } from '@spinajs/email';
import { AuthzConfigError, AuthzService, DefaultAuthzAdmin, SYSTEM } from '@spinajs/authz';
import type { Principal } from '@spinajs/authz';
import { PasswordResetService, PasswordService } from '@spinajs/authn/contracts';
import { Log } from '@spinajs/log';
import { Connection, DeleteQueryBuilder, InsertQueryBuilder, Model, QueryMiddleware, WriteObserver } from '@spinajs/orm';
import type { CaptureInterest, CapturedWrite, QueryBuilder, WriteStatement } from '@spinajs/orm';

import { RBAC_USER_MODEL, User, UserCreated, UserCreatedIncomplete, USER_COMMON_METADATA } from '../src/index.js';
import { create } from '../src/actions.js';
import { globalRolesOf, rootAuthz } from './support/authz-host.js';
import { INVITE_LINK, TestPasswordResetService, TestPasswordService, passwordCalls, resetPasswordCalls } from './support/password-service.js';
import { testHasher } from './support/hasher.js';
import { ThrowingAfterHook, withHook } from './hooks/support.js';
import { bootUsersDb, registerUsersTestHost } from './support/users-db.js';

chai.use(chaiAsPromised);

async function rejection(p: Promise<unknown>): Promise<Error> {
  const err = await p.then(
    () => undefined,
    (e: unknown) => e as Error,
  );
  expect(err, 'expected a rejection').to.be.instanceOf(Error);
  return err as Error;
}

async function nothingWritten(login: string): Promise<void> {
  expect(await User.query().withDeleted().whereLogin(login).first(), 'no row, not even a soft-deleted one').to.not.exist;
}

const deletes: { model: string; rows: number }[] = [];

class DeleteRecorder extends WriteObserver {
  interest(statement: WriteStatement): CaptureInterest | undefined {
    return statement.kind === 'delete' ? { columns: [], transactional: false } : undefined;
  }

  observe(write: CapturedWrite): Promise<void> {
    deletes.push({ model: write.model.name, rows: write.rows.filter((r) => r.after === undefined).length });
    return Promise.resolve();
  }
}

/** What tenancy-orm's tenant filter does on a tenant model: a write without the model is refused. */
class RefuseBareDeletes extends QueryMiddleware {
  afterQueryCreation(): void {}

  beforeQueryExecution(query: QueryBuilder): void {
    if (query instanceof DeleteQueryBuilder && query.Model === undefined) throw new Error(`bare delete on ${query.Table}`);
  }
}

/** An application row filter keyed on the model: the user delete then reaches no row. */
class NarrowUserDeletes extends QueryMiddleware {
  afterQueryCreation(query: QueryBuilder): void {
    if (query instanceof DeleteQueryBuilder && query.Model === User) query.where('Id', -1);
  }

  beforeQueryExecution(): void {}
}

describe('create(user, roles?)', function () {
  this.timeout(30000);

  let emit: sinon.SinonStub;

  before(registerUsersTestHost);

  beforeEach(async () => {
    emit = sinon.stub(DefaultQueueService.prototype, 'emit').returns(Promise.resolve(undefined));
    resetPasswordCalls();

    await bootUsersDb();
  });

  afterEach(() => {
    sinon.restore();
    DI.clearCache();
  });

  describe('roles', () => {
    it('grants the roles it is given as GLOBAL assignments', async () => {
      const { User: u } = await create({ Email: 'given@spinajs.pl', Login: 'given', Password: 'passw0rd123' }, ['editor', ' normal ']);

      expect(await globalRolesOf(u.Uuid)).to.have.members(['editor', 'normal']);
    });

    it('grants authz.rbac.defaultRoles when it is given none (L1-1)', async () => {
      const { User: u } = await create({ Email: 'defaults@spinajs.pl', Login: 'defaults', Password: 'passw0rd123' });
      const { User: empty } = await create({ Email: 'defaults2@spinajs.pl', Login: 'defaults2', Password: 'passw0rd123' }, []);

      expect(await globalRolesOf(u.Uuid)).to.deep.eq(['user']);
      expect(await globalRolesOf(empty.Uuid)).to.deep.eq(['user']);
    });

    it('creates a user without roles when it is given none and no defaults are configured', async () => {
      DI.get(Configuration)!.set('authz.rbac.defaultRoles', undefined);

      const { User: u } = await create({ Email: 'bare@spinajs.pl', Login: 'bare', Password: 'passw0rd123' });

      expect(await globalRolesOf(u.Uuid)).to.deep.eq([]);
    });

    it('refuses a role AuthzAdmin would refuse before anything is written', async () => {
      const err = await rejection(create({ Email: 'refused@spinajs.pl', Login: 'refused' }, ['admin.users']));

      expect(err).to.be.instanceOf(InvalidArgument);
      expect((err as InvalidArgument).errorCode).to.eq('not_assignable');
      await nothingWritten('refused');
      expect(passwordCalls).to.deep.eq([]);
    });

    it('removes the inserted account and rethrows when the real grant fails', async () => {
      const execute = DefaultAuthzAdmin.prototype.execute;
      sinon.stub(DefaultAuthzAdmin.prototype, 'execute').callsFake(function (this: DefaultAuthzAdmin, ...args: Parameters<DefaultAuthzAdmin['execute']>) {
        return args[2]?.dryRun ? execute.apply(this, args) : Promise.reject(new Error('assignment store down'));
      });

      await expect(create({ Email: 'half@spinajs.pl', Login: 'half', Metadata: { 'user:phone': '1' } }, ['editor'])).to.be.rejectedWith('assignment store down');

      await nothingWritten('half');
    });

    it('passes the actor to AuthzAdmin, so its guard runs for a caller', async () => {
      const { User: assigner } = await create({ Email: 'assigner@spinajs.pl', Login: 'assigner', Password: 'passw0rd123' }, ['assigner']);
      const actor: Principal = { type: 'user', id: assigner.Uuid, authenticated: true, source: 'session', attributes: {} };

      const err = await rejection(create({ Email: 'escalated@spinajs.pl', Login: 'escalated', Password: 'passw0rd123' }, ['admin'], actor));

      expect((err as { code?: string }).code).to.eq('escalation');
      await nothingWritten('escalated');
    });
  });

  describe('a supplied password', () => {
    it('is checked, then set through PasswordService after the insert, by the actor', async () => {
      const { User: u } = await create({ Email: 'pw@spinajs.pl', Login: 'pw', Password: 'passw0rd123' });

      expect(passwordCalls).to.have.lengthOf(1);
      expect(passwordCalls[0]).to.deep.include({ method: 'set', id: { type: 'user', id: u.Uuid }, password: 'passw0rd123', actor: { type: SYSTEM.type, id: SYSTEM.id }, newIdentity: true });
      expect(await testHasher.verify((await User.query().whereLogin('pw').firstOrFail()).Password, 'passw0rd123')).to.eq(true);
    });

    it('that breaks the policy refuses the create with E_PASSWORD_DOES_NOT_MEET_REQUIREMENTS, before anything is written', async () => {
      const err = await rejection(create({ Email: 'weak@spinajs.pl', Login: 'weak', Password: 'short' }));

      expect(err).to.be.instanceOf(InvalidArgument);
      expect((err as InvalidArgument).fieldName).to.eq('password');
      expect((err as InvalidArgument).errorCode).to.eq('E_PASSWORD_DOES_NOT_MEET_REQUIREMENTS');
      await nothingWritten('weak');
    });

    it("gets the plain 'created' mail, no invite and no invite marker", async () => {
      await create({ Email: 'welcome@spinajs.pl', Login: 'welcome', Password: 'passw0rd123' });

      const user = await User.query().whereLogin('welcome').populate('Metadata').firstOrFail();
      expect(user.Metadata[USER_COMMON_METADATA.USER_INVITE_PENDING]).to.not.be.ok;
      expect(passwordCalls.map((c) => c.method)).to.deep.eq(['set']);
      expect(emit.args.map((a) => a[0]).filter((e) => e instanceof EmailSend)).to.have.lengthOf(1);
    });

    it('that PasswordService.set refuses after the insert removes the account again', async () => {
      sinon.stub(TestPasswordService.prototype, 'set').resolves({ status: 'rejected', violations: ['rule'] });

      const err = await rejection(create({ Email: 'setrefused@spinajs.pl', Login: 'setrefused', Password: 'passw0rd123' }));

      expect(err).to.be.instanceOf(InvalidArgument);
      await nothingWritten('setrefused');
    });

    it('that PasswordService.set fails to store removes the account again and rethrows', async () => {
      sinon.stub(TestPasswordService.prototype, 'set').rejects(new Error('credential store down'));

      await expect(create({ Email: 'setfailed@spinajs.pl', Login: 'setfailed', Password: 'passw0rd123' })).to.be.rejectedWith('credential store down');

      await nothingWritten('setfailed');
    });

    it('is not returned', async () => {
      const result = await create({ Email: 'noecho@spinajs.pl', Login: 'noecho', Password: 'passw0rd123' });

      expect(Object.keys(result)).to.deep.eq(['User']);
    });
  });

  describe('without a password', () => {
    it('stores none, marks the account invite-pending and invites it through PasswordResetService', async () => {
      const { User: u } = await create({ Email: 'invited@spinajs.pl', Login: 'invited' }, ['editor']);

      const user = await User.query().whereLogin('invited').populate('Metadata').firstOrFail();
      expect(user.Metadata[USER_COMMON_METADATA.USER_INVITE_PENDING]).to.eq(true);
      expect(user.IsActive).to.eq(false);
      expect(passwordCalls).to.have.lengthOf(1);
      expect(passwordCalls[0]).to.deep.include({ method: 'invite', id: { type: 'user', id: u.Uuid }, actor: { type: SYSTEM.type, id: SYSTEM.id } });
    });

    it('hands PasswordResetService only the reference of a caller actor', async () => {
      const { User: admin } = await create({ Email: 'creator@spinajs.pl', Login: 'creator', Password: 'passw0rd123' }, ['admin']);
      const actor: Principal = { type: 'user', id: admin.Uuid, authenticated: true, source: 'session', identity: admin, attributes: {} };
      resetPasswordCalls();

      await create({ Email: 'byadmin@spinajs.pl', Login: 'byadmin' }, ['editor'], actor);

      expect(passwordCalls[0].actor).to.deep.eq({ type: 'user', id: admin.Uuid });
    });

    it('leaves an invited account with a stored value that no password verifies against', async () => {
      const { User: invited } = await create({ Email: 'nologin@spinajs.pl', Login: 'nologin' });

      expect(await testHasher.verify((await User.query().where('Uuid', invited.Uuid).firstOrFail()).Password, 'passw0rd123')).to.eq(false);
    });

    it('that fails to invite says the account exists, with its Uuid, so the invite can be sent again', async () => {
      sinon.stub(TestPasswordResetService.prototype, 'invite').rejects(new Error('mail down: https://app.test/reset?token=s3cret'));

      const err = await rejection(create({ Email: 'uninvited@spinajs.pl', Login: 'uninvited' }, ['editor']));

      const user = await User.query().whereLogin('uninvited').firstOrFail();
      expect(err).to.be.instanceOf(UserCreatedIncomplete);
      expect((err as UserCreatedIncomplete).data).to.deep.eq({ user: user.Uuid, resendInvite: true, error: 'Error' });
      expect(err.message).to.contain(user.Uuid);
      expect(JSON.stringify({ message: err.message, data: (err as UserCreatedIncomplete).data, inner: (err as { inner?: unknown }).inner ?? null })).to.not.contain('s3cret');
      expect(await globalRolesOf(user.Uuid)).to.deep.eq(['editor']);
    });

    // D17: an after hook of users.create runs once the invite is out; its failure is logged, never UserCreatedIncomplete.
    it('whose users.create after hook fails still answers the account, invited', async () => {
      const hook = new ThrowingAfterHook(['users.create']);

      const { User: created } = await withHook(hook, () => create({ Email: 'aftercreate@spinajs.pl', Login: 'aftercreate' }));

      const user = await User.query().whereLogin('aftercreate').firstOrFail();
      expect(created.Uuid).to.eq(user.Uuid);
      expect(hook.seen).to.have.lengthOf(1);
      expect(passwordCalls.map((c) => c.method)).to.deep.eq(['invite']);
    });

    it('sends no users mail and writes no reset token', async () => {
      await create({ Email: 'nomail@spinajs.pl', Login: 'nomail' });

      const user = await User.query().whereLogin('nomail').populate('Metadata').firstOrFail();
      expect(emit.args.map((a) => a[0]).filter((e) => e instanceof EmailSend)).to.deep.eq([]);
      expect(Object.keys(user.Metadata).some((k) => k.startsWith('user:pwd_reset:'))).to.eq(false);
      expect(emit.args.map((a) => a[0]).some((e) => e instanceof UserCreated)).to.eq(true);
    });
  });

  describe('without a password, asked for the invite link', () => {
    const askLink = (login: string, data: { Password?: string } = {}) => create({ Email: `${login}@spinajs.pl`, Login: login, ...data }, ['editor'], SYSTEM, { inviteLink: true });

    it('answers the link instead of having the invite mailed, for an account marked invite-pending', async () => {
      const { User: u, Invite } = await askLink('linked');

      expect(Invite).to.deep.eq(INVITE_LINK);
      expect(passwordCalls).to.have.lengthOf(1);
      expect(passwordCalls[0]).to.deep.include({ method: 'inviteLink', id: { type: 'user', id: u.Uuid }, actor: { type: SYSTEM.type, id: SYSTEM.id } });
      const user = await User.query().whereLogin('linked').populate('Metadata').firstOrFail();
      expect(user.Metadata[USER_COMMON_METADATA.USER_INVITE_PENDING]).to.eq(true);
    });

    it('answers no Invite unless asked', async () => {
      expect(Object.keys(await create({ Email: 'unasked@spinajs.pl', Login: 'unasked' }))).to.deep.eq(['User']);
    });

    it('is refused before anything is written when no PasswordResetService is registered', async () => {
      const hasRegistered = DI.RootContainer.hasRegistered.bind(DI.RootContainer);
      sinon.stub(DI.RootContainer, 'hasRegistered').callsFake((token: unknown, parent?: boolean) => (token === PasswordResetService ? false : hasRegistered(token as never, parent)));

      const err = await rejection(askLink('nolinks'));

      expect(err).to.be.instanceOf(InvalidOption);
      expect(err.message).to.contain('PasswordResetService');
      await nothingWritten('nolinks');
    });

    it('is refused before anything is written together with a password', async () => {
      const err = await rejection(askLink('both', { Password: 'passw0rd123' }));

      expect(err).to.be.instanceOf(InvalidArgument);
      await nothingWritten('both');
    });

    it('that fails to make the link says the account exists, without the error text', async () => {
      sinon.stub(TestPasswordResetService.prototype, 'inviteLink').rejects(new Error(`down: ${INVITE_LINK.url}`));

      const err = await rejection(askLink('unlinked'));

      const user = await User.query().whereLogin('unlinked').firstOrFail();
      expect(err).to.be.instanceOf(UserCreatedIncomplete);
      expect((err as UserCreatedIncomplete).data).to.deep.eq({ user: user.Uuid, resendInvite: true, error: 'Error' });
      expect(JSON.stringify({ message: err.message, data: (err as UserCreatedIncomplete).data, inner: (err as { inner?: unknown }).inner ?? null })).to.not.contain('s3cret-link');
    });

    it('SR-09 hands the link to the caller only: no hook, event or queued job has it', async () => {
      const hook = new ThrowingAfterHook(['users.create']);

      const { Invite } = await withHook(hook, () => askLink('quiet'));

      expect(Invite).to.deep.eq(INVITE_LINK);
      expect(hook.seen).to.have.lengthOf(1);
      expect(emit.calledWithMatch(sinon.match.instanceOf(UserCreated))).to.eq(true);
      expect(JSON.stringify([hook.seen, emit.args])).to.not.contain('s3cret-link');
    });
  });

  describe('a half-created account', () => {
    beforeEach(() => {
      deletes.length = 0;
      DI.register(DeleteRecorder).as(WriteObserver);
    });

    afterEach(() => {
      DI.unregister(DeleteRecorder);
      // An asValue registration survives DI.clearCache(), and the bootstrapper only fills an empty key.
      DI.register(User).asValue(RBAC_USER_MODEL, true);
    });

    it('is deleted through the metadata and user models, so a write observer sees both deletes', async () => {
      const execute = sinon.stub(DefaultAuthzAdmin.prototype, 'execute');
      execute.callsFake(function (this: DefaultAuthzAdmin, ...args: Parameters<DefaultAuthzAdmin['execute']>) {
        return args[2]?.dryRun ? execute.wrappedMethod.apply(this, args) : Promise.reject(new Error('assignment store down'));
      });

      await expect(create({ Email: 'observed@spinajs.pl', Login: 'observed' }, ['editor'])).to.be.rejectedWith('assignment store down');

      expect(deletes).to.deep.eq([
        { model: 'UserMetadataBase', rows: 1 },
        { model: 'User', rows: 1 },
      ]);
      await nothingWritten('observed');
    });

    it('is deleted when a query middleware refuses deletes without a model', async () => {
      DI.register(RefuseBareDeletes).as(QueryMiddleware);
      try {
        sinon.stub(TestPasswordService.prototype, 'set').rejects(new Error('credential store down'));

        await expect(create({ Email: 'baredelete@spinajs.pl', Login: 'baredelete', Password: 'passw0rd123' })).to.be.rejectedWith('credential store down');

        await nothingWritten('baredelete');
      } finally {
        DI.unregister(RefuseBareDeletes);
      }
    });

    it('that the delete does not reach is logged by its ids, and the original error is rethrown', async () => {
      DI.register(NarrowUserDeletes).as(QueryMiddleware);
      try {
        const warn = sinon.spy(DI.resolve(Log, ['rbac']), 'warn');
        sinon.stub(TestPasswordService.prototype, 'set').rejects(new Error('credential store down'));

        await expect(create({ Email: 'narrowed@spinajs.pl', Login: 'narrowed', Password: 'passw0rd123' })).to.be.rejectedWith('credential store down');

        const left = await User.query().whereLogin('narrowed').firstOrFail();
        expect(warn.callCount).to.eq(1);
        expect(warn.firstCall.args[0]).to.deep.eq({ userId: left.Id, userUuid: left.Uuid, rows: 0 });
      } finally {
        DI.unregister(NarrowUserDeletes);
      }
    });

    it("with a user model on another table, writes nothing to users and leaves that table's rows", async () => {
      const driver = User.query().Driver;
      await driver.schema().createTable('app_users', (table) => {
        table.int('Id').primaryKey();
        table.string('Login', 32);
      });
      for (let id = 1; id <= 20; id++) await driver.insert().into('app_users').values({ Id: id, Login: `other${id}` });

      // Unsupported (the docs keep a user model on `users`), but nothing refuses it. Declared after the boot:
      // db.StrictTableCheck refuses a registered model whose table is missing.
      @Connection('default')
      @Model('app_users')
      class OtherTableUser extends User {}
      DI.register(OtherTableUser).asValue(RBAC_USER_MODEL, true);
      try {
        await expect(create({ Email: 'othertable@spinajs.pl', Login: 'othertable', Password: 'passw0rd123' })).to.be.rejected;

        expect(await driver.select().from('app_users'), 'the other table is untouched').to.have.lengthOf(20);
        await nothingWritten('othertable');
      } finally {
        DI.unregister(OtherTableUser);
      }
    });

    it('inserts and removes the account through the registered user model', async () => {
      // Declared after the boot, as OtherTableUser above: a second model on `users` must not exist for the other tests.
      @Connection('default')
      @Model('users')
      class AppUser extends User {}
      const seen: string[] = [];
      class RecordUserWrites extends QueryMiddleware {
        afterQueryCreation(): void {}

        beforeQueryExecution(query: QueryBuilder): void {
          if ((query instanceof InsertQueryBuilder || query instanceof DeleteQueryBuilder) && query.Table === 'users') seen.push(`${query instanceof InsertQueryBuilder ? 'insert' : 'delete'} ${query.Model?.name}`);
        }
      }
      DI.register(AppUser).asValue(RBAC_USER_MODEL, true);
      DI.register(RecordUserWrites).as(QueryMiddleware);
      try {
        sinon.stub(TestPasswordService.prototype, 'set').rejects(new Error('credential store down'));

        await expect(create({ Email: 'app@spinajs.pl', Login: 'appmodel', Password: 'passw0rd123' })).to.be.rejectedWith('credential store down');

        await nothingWritten('appmodel');
        expect(seen).to.deep.equal(['insert AppUser', 'delete AppUser']);
      } finally {
        DI.unregister(RecordUserWrites);
      }
    });
  });

  describe('PasswordService', () => {
    it('missing from DI refuses the create, with or without a password, before anything is written', async () => {
      const hasRegistered = DI.RootContainer.hasRegistered.bind(DI.RootContainer);
      sinon.stub(DI.RootContainer, 'hasRegistered').callsFake((token: unknown, parent?: boolean) => (token === PasswordService ? false : hasRegistered(token as never, parent)));

      await expect(create({ Email: 'nopw1@spinajs.pl', Login: 'nopw1', Password: 'passw0rd123' })).to.be.rejectedWith(InvalidOption, /PasswordService/);
      await expect(create({ Email: 'nopw2@spinajs.pl', Login: 'nopw2' })).to.be.rejectedWith(InvalidOption, /PasswordService/);
      await nothingWritten('nopw1');
      await nothingWritten('nopw2');
    });
  });

  describe('authz.rbac.defaultRoles boot check (L1-1)', () => {
    for (const [value, fragment] of [
      [['ghost'], "role 'ghost'"],
      [['admin.users'], "role 'admin.users'"],
    ] as const) {
      it(`fails the root boot for ${JSON.stringify(value)}`, async () => {
        DI.get(Configuration)!.set('authz.rbac.defaultRoles', value);

        const err = await rejection(DI.resolve(AuthzService) as Promise<unknown>);

        expect(err).to.be.instanceOf(AuthzConfigError);
        expect(err.message).to.contain('authz.rbac.defaultRoles');
        expect(err.message).to.contain(fragment);
      });
    }

    it('boots with valid default roles', async () => {
      expect(await rootAuthz()).to.be.instanceOf(AuthzService);
    });
  });
});
