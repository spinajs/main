import { Bootstrapper, DI } from '@spinajs/di';
import chaiAsPromised from 'chai-as-promised';
import * as chai from 'chai';
import { expect } from 'chai';
import * as sinon from 'sinon';
import { Configuration } from '@spinajs/configuration';
import { InvalidArgument } from '@spinajs/exceptions';
import { migrateTestDatabase } from '@spinajs/orm/testing';
import { SqliteOrmDriver } from '@spinajs/orm-sqlite';
import { DefaultQueueService } from '@spinajs/queue';
import { AuthzAdminFailure, DefaultAuthzAdmin, GLOBAL, SYSTEM } from '@spinajs/authz';
import type { Principal } from '@spinajs/authz';
import { AUTHZ_ASSIGNMENT_TABLE, subjectFromColumns, subjectKeyOf } from '@spinajs/authz-rbac';
import { v4 as uuidv4 } from 'uuid';
import { join, normalize, resolve } from 'path';

import { User, globalRoleHoldersQuery, rootAuthzAdmin, userRef } from '../src/index.js';
import { create, getUsersByRole } from '../src/actions.js';
import { TestConfiguration } from './common.test.js';
import { TEST_USER_UUID } from './migration/rbac.migration.js';
import { globalAssignmentRoles, globalRolesOf, registerAuthzHost, rootAdmin } from './support/authz-host.js';

chai.use(chaiAsPromised);

function dir(path: string) {
  return resolve(normalize(join(process.cwd(), 'test', path)));
}

async function refusal(p: Promise<unknown>): Promise<InvalidArgument> {
  const err = await p.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(err).to.be.instanceOf(InvalidArgument);
  return err as InvalidArgument;
}

async function adminFailure(p: Promise<unknown>): Promise<AuthzAdminFailure> {
  const err = await p.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(err).to.be.instanceOf(AuthzAdminFailure);
  return err as AuthzAdminFailure;
}

function userPrincipal(uuid: string): Principal {
  return { type: 'user', id: uuid, authenticated: true, source: 'session', attributes: {} };
}

async function assignGlobal(uuid: string, role: string, actor: Principal = SYSTEM): Promise<void> {
  await (await rootAdmin()).assign(actor, { subject: { type: 'user', id: uuid }, role, scope: GLOBAL });
}

async function revokeGlobal(uuid: string, role: string, actor: Principal = SYSTEM): Promise<void> {
  await (await rootAdmin()).executeOrThrow(actor, [{ kind: 'assignment.revokeWhere', scope: GLOBAL, subject: { type: 'user', id: uuid }, role }]);
}

/** An authz_assignment row AuthzAdmin would refuse to write (past expiry) or one naming a subject set. */
async function insertAssignmentRow(row: { subject_type: string; subject_id: string; subject_role?: string; role: string; scope_type: string; scope_id?: string; expires_at?: Date | null }): Promise<void> {
  await User.query()
    .Driver.insert()
    .into(AUTHZ_ASSIGNMENT_TABLE)
    .values({ id: uuidv4(), subject_role: '', scope_id: '', tags: '', expires_at: null, granted_by: null, source: 'test', created_at: new Date(), ...row, subject_key: subjectKeyOf(subjectFromColumns(row.subject_type, row.subject_id, row.subject_role ?? '')) });
}

describe('roles as GLOBAL assignments (H13)', function () {
  this.timeout(30000);

  before(() => {
    DI.register(TestConfiguration).as(Configuration);
    DI.register(SqliteOrmDriver).as('orm-driver-sqlite');
    registerAuthzHost();
  });

  beforeEach(async () => {
    sinon.stub(DefaultQueueService.prototype, 'emit').returns(Promise.resolve(undefined));

    for (const b of await DI.resolve(Array.ofType(Bootstrapper))) {
      await b.bootstrap();
    }

    await DI.resolve(Configuration, [null, null, [dir('./config')]]);
    await migrateTestDatabase();
  });

  afterEach(() => {
    sinon.restore();
    DI.clearCache();
  });

  describe('users table', () => {
    it('has no Role column', async () => {
      const columns = await User.query().Driver.schema().tableInfo('users');

      expect(columns?.map((c) => c.Name)).to.not.include('Role');
    });

    it('stores a user built without roles, and reads it back without one', async () => {
      const u = new User({ Email: 'plain@spinajs.pl', Login: 'plain', Password: 'x', IsActive: true });
      await u.insert();

      const read = await User.query().whereLogin('plain').firstOrFail();
      expect((read as unknown as { Role?: unknown }).Role).to.eq(undefined);
    });
  });

  describe('userRef', () => {
    it('names a user by its Uuid', () => {
      expect(userRef(TEST_USER_UUID)).to.deep.eq({ type: 'user', id: TEST_USER_UUID });
    });
  });

  describe('rootAuthzAdmin', () => {
    it('is the AuthzAdmin of the root AuthzService', async () => {
      expect(await rootAuthzAdmin()).to.equal(await rootAdmin());
    });
  });

  describe('create', () => {
    it('grants its roles as GLOBAL assignments of user:<Uuid>', async () => {
      const { User: u } = await create({ Email: 'assigned@spinajs.pl', Login: 'assigned', Password: 'passw0rd123' }, ['user', ' editor ', 'user']);

      expect(await globalAssignmentRoles(u.Uuid)).to.have.members(['user', 'editor']);
    });

    it('refuses an unknown role through AuthzAdmin and writes nothing', async () => {
      const err = await refusal(create({ Email: 'ghost@spinajs.pl', Login: 'ghost', Password: 'passw0rd123' }, ['user', 'not-a-role']));

      expect(err.fieldName).to.eq('roles');
      expect(err.errorCode).to.eq('unknown_role');
      expect(await User.query().whereLogin('ghost').first()).to.not.exist;
    });

    it('refuses a role that is not assignable', async () => {
      const err = await refusal(create({ Email: 'unassignable@spinajs.pl', Login: 'unassignable', Password: 'passw0rd123' }, ['admin.users']));

      expect(err.errorCode).to.eq('not_assignable');
      expect(await User.query().whereLogin('unassignable').first()).to.not.exist;
    });

    it('removes the inserted account when its roles fail to be written after the dry run', async () => {
      const execute = DefaultAuthzAdmin.prototype.execute;
      const stub = sinon.stub(DefaultAuthzAdmin.prototype, 'execute').callsFake(function (this: DefaultAuthzAdmin, ...args: Parameters<DefaultAuthzAdmin['execute']>) {
        return args[2]?.dryRun ? execute.apply(this, args) : Promise.reject(new Error('assignment store down'));
      });

      await expect(create({ Email: 'rollback@spinajs.pl', Login: 'rollback', Password: 'passw0rd123', Metadata: { 'user:phone': '123' } }, ['user'])).to.be.rejectedWith('assignment store down');
      expect(await User.query().withDeleted().whereLogin('rollback').first(), 'no row, not even a soft-deleted one').to.not.exist;

      stub.restore();
      const { User: u } = await create({ Email: 'rollback@spinajs.pl', Login: 'rollback', Password: 'passw0rd123' }, ['user']);
      expect(await globalRolesOf(u.Uuid)).to.deep.eq(['user']);
    });
  });

  describe('role writes through AuthzAdmin', () => {
    it('assigning a held GLOBAL role again keeps one assignment', async () => {
      await assignGlobal(TEST_USER_UUID, 'editor');
      await assignGlobal(TEST_USER_UUID, 'editor');

      expect((await globalAssignmentRoles(TEST_USER_UUID)).filter((r) => r === 'editor')).to.have.lengthOf(1);
    });

    it('assign and revoke publish no users queue event: RoleAssigned and RoleRevoked come from AuthzAdmin (B27)', async () => {
      const emit = DefaultQueueService.prototype.emit as sinon.SinonStub;

      await assignGlobal(TEST_USER_UUID, 'editor');
      await revokeGlobal(TEST_USER_UUID, 'editor');

      expect(emit.callCount).to.eq(0);
    });

    it('assign refuses an unknown role', async () => {
      const err = await adminFailure(assignGlobal(TEST_USER_UUID, 'not-a-role'));

      expect(err.code).to.eq('unknown_role');
    });

    it("assign with an actor runs AuthzAdmin's guard: no escalation", async () => {
      const { User: assigner } = await create({ Email: 'assigner@spinajs.pl', Login: 'assigner', Password: 'passw0rd123' }, ['assigner']);
      const actor = userPrincipal(assigner.Uuid);

      const target = new User({ Email: 'target@spinajs.pl', Login: 'target', Password: 'x', IsActive: true });
      await target.insert();

      await assignGlobal(target.Uuid, 'editor', actor);
      const err = await adminFailure(assignGlobal(target.Uuid, 'admin', actor));

      expect(err.code).to.eq('escalation');
      expect(await globalRolesOf(target.Uuid)).to.deep.eq(['editor']);
    });

    it('assign with an unprivileged actor is refused even for a held role, so it reveals nothing', async () => {
      const { User: plain } = await create({ Email: 'plain-actor@spinajs.pl', Login: 'plain-actor', Password: 'passw0rd123' }, ['user']);

      const err = await adminFailure(assignGlobal(TEST_USER_UUID, 'admin', userPrincipal(plain.Uuid)));

      expect(err.code).to.eq('forbidden');
    });

    it("revoke with an actor runs AuthzAdmin's guard (self lockout); as SYSTEM it does not", async () => {
      const err = await adminFailure(revokeGlobal(TEST_USER_UUID, 'admin', userPrincipal(TEST_USER_UUID)));

      expect(err.code).to.eq('self_lockout');
      expect(await globalRolesOf(TEST_USER_UUID)).to.include('admin');

      await revokeGlobal(TEST_USER_UUID, 'admin');
      expect(await globalRolesOf(TEST_USER_UUID)).to.not.include('admin');
    });

    it('revoke removes the GLOBAL assignment and leaves the others', async () => {
      await assignGlobal(TEST_USER_UUID, 'editor');
      await revokeGlobal(TEST_USER_UUID, 'editor');

      const roles = await globalRolesOf(TEST_USER_UUID);
      expect(roles).to.not.include('editor');
      expect(roles).to.include('admin');
    });
  });

  describe('role holders', () => {
    it('getUsersByRole answers from assignments', async () => {
      const u = new User({ Email: 'holder@spinajs.pl', Login: 'holder', Password: 'x', IsActive: true });
      await u.insert();
      await (await rootAdmin()).assign(SYSTEM, { subject: { type: 'user', id: u.Uuid }, role: 'normal', scope: GLOBAL });

      expect((await getUsersByRole(['normal'])).map((x) => x.Login)).to.deep.eq(['holder']);
      const admins = (await getUsersByRole(['admin'])).map((x) => x.Login);
      expect(admins).to.include('test');
      expect(admins, 'a soft-deleted holder').to.not.include('test-deleted');
    });

    it('getUsersByRole ignores an assignment at another scope', async () => {
      const u = new User({ Email: 'scoped@spinajs.pl', Login: 'scoped', Password: 'x', IsActive: true });
      await u.insert();
      await (await rootAdmin()).assign(SYSTEM, { subject: { type: 'user', id: u.Uuid }, role: 'normal', scope: { type: 'project', id: 'p1' } });

      expect(await getUsersByRole(['normal'])).to.deep.eq([]);
    });

    it('getUsersByRole leaves out expired, scoped and subject-set rows', async () => {
      const u = new User({ Email: 'excluded@spinajs.pl', Login: 'excluded', Password: 'x', IsActive: true });
      await u.insert();
      await insertAssignmentRow({ subject_type: 'user', subject_id: u.Uuid, role: 'editor', scope_type: GLOBAL.type, expires_at: new Date(Date.now() - 3600 * 1000) });
      await insertAssignmentRow({ subject_type: 'user', subject_id: u.Uuid, role: 'editor', scope_type: 'project', scope_id: 'p1' });
      // A subject set whose scope is this user's own ref: only the subject_role filter leaves it out.
      await insertAssignmentRow({ subject_type: 'user', subject_id: u.Uuid, subject_role: 'group.member', role: 'editor', scope_type: GLOBAL.type });

      expect(await getUsersByRole(['editor'])).to.deep.eq([]);
    });
  });

  describe('User.globalRoles', () => {
    it('lists the live GLOBAL roles of the user itself, each once', async () => {
      const { User: u } = await create({ Email: 'roles@spinajs.pl', Login: 'roles', Password: 'passw0rd123' }, ['user', 'editor']);
      await insertAssignmentRow({ subject_type: 'user', subject_id: u.Uuid, role: 'admin', scope_type: GLOBAL.type, expires_at: new Date(Date.now() - 60_000) });
      await insertAssignmentRow({ subject_type: 'user', subject_id: u.Uuid, role: 'admin', scope_type: 'project', scope_id: 'p1' });

      expect(await u.globalRoles()).to.have.members(['user', 'editor']).and.have.lengthOf(2);
    });

    it('is empty for a user without roles', async () => {
      const u = new User({ Email: 'bare@spinajs.pl', Login: 'bare', Password: 'x', IsActive: true });
      await u.insert();

      expect(await u.globalRoles()).to.deep.eq([]);
    });
  });

  describe('User.whereGlobalRole() and whereNotGlobalRole()', () => {
    let editor: User;
    let viewer: User;

    beforeEach(async () => {
      ({ User: editor } = await create({ Email: 'ed@spinajs.pl', Login: 'the-editor', Password: 'passw0rd123' }, ['editor']));
      ({ User: viewer } = await create({ Email: 'vi@spinajs.pl', Login: 'the-viewer', Password: 'passw0rd123' }, ['user']));
    });

    const among = (users: User[]) => users.map((u) => u.Login).filter((login) => login.startsWith('the-'));

    it('splits the users by a role held at GLOBAL now', async () => {
      await insertAssignmentRow({ subject_type: 'user', subject_id: viewer.Uuid, role: 'editor', scope_type: GLOBAL.type, expires_at: new Date(Date.now() - 60_000) });

      expect(among(await User.query().whereGlobalRole('editor'))).to.deep.eq(['the-editor']);
      expect(among(await User.query().whereNotGlobalRole('editor'))).to.deep.eq(['the-viewer']);
    });

    it('take several roles: any of them, or none of them', async () => {
      expect(among(await User.query().whereGlobalRole(['editor', 'user']))).to.have.members(['the-editor', 'the-viewer']);
      expect(among(await User.query().whereNotGlobalRole(['editor', 'user']))).to.deep.eq([]);
    });

    it('chain with the other scopes and work inside a where group', async () => {
      const found = await User.query()
        .notDeleted()
        .where(function () {
          this.whereGlobalRole('editor').orWhere(function () {
            this.whereEmail('vi@spinajs.pl');
          });
        });

      expect(among(found)).to.have.members(['the-editor', 'the-viewer']);
    });

    it('narrow an update', async () => {
      await User.update({ IsActive: false }).whereUuid(viewer.Uuid).whereGlobalRole('editor');
      expect((await User.getByUuid(viewer.Uuid))?.IsActive).to.eq(viewer.IsActive);

      await User.update({ IsActive: false }).whereGlobalRole('editor');
      expect((await User.getByUuid(editor.Uuid))?.IsActive).to.eq(false);
    });

    it('refuse an empty role list and a blank role, which would list nobody or everybody', () => {
      for (const roles of [[], '', ' ', ['editor', '']]) {
        expect(() => User.query().whereGlobalRole(roles), JSON.stringify(roles)).to.throw(InvalidArgument);
        expect(() => User.query().whereNotGlobalRole(roles), JSON.stringify(roles)).to.throw(InvalidArgument);
      }
    });
  });

  describe('globalRoleHoldersQuery', () => {
    it('selects the users holding a role at GLOBAL now', async () => {
      const { User: holder } = await create({ Email: 'h@spinajs.pl', Login: 'holder', Password: 'passw0rd123' }, ['editor']);
      const { User: expired } = await create({ Email: 'e@spinajs.pl', Login: 'expired', Password: 'passw0rd123' }, ['user']);
      await insertAssignmentRow({ subject_type: 'user', subject_id: expired.Uuid, role: 'editor', scope_type: GLOBAL.type, expires_at: new Date(Date.now() - 60_000) });

      const found = await User.query().whereIn('Uuid', globalRoleHoldersQuery(User.query().Driver, ['editor']));

      const uuids = found.map((u) => u.Uuid);
      expect(uuids).to.include(holder.Uuid);
      expect(uuids).to.not.include(expired.Uuid);
    });
  });
});
