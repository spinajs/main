import 'mocha';
import { expect } from 'chai';
import sinon from 'sinon';

import { DI } from '@spinajs/di';
import { Configuration } from '@spinajs/configuration';
import { DefaultQueueService } from '@spinajs/queue';
import { Ok } from '@spinajs/http';
import { Forbidden, ResourceNotFound } from '@spinajs/exceptions';
import { AuthzService, SYSTEM } from '@spinajs/authz';
import type { Principal } from '@spinajs/authz';
import { User, ban } from '@spinajs/users';

import { resetPasswordCalls } from '../support/password-service.js';
import { globalRolesOf, seedRoles, unseedRoles } from '../support/authz-host.js';
import { ADMIN2_UUID, ADMIN_UUID, AdminWorld, USER_UUID, bootAdminWorld, byUuid, principalOf, registerAdminWorld } from '../support/admin-world.js';
import { ownedCache } from '../support/owned-cache.js';
import { setPastSchema } from '../support/set-past-schema.js';
import { NO_REQUEST, passLifecycleGates } from '../support/lifecycle-gates.js';
import { AccountStanding } from '../../src/index.js';

/**
 * The lifecycle routes that take an account out of service (delete, deactivate, ban) are
 * not AuthzAdmin commands, so AccountGuard applies the self-lockout and last-privileged-holder rules of
 * `authz.admin.guard` to them.
 */

const LAST_HOLDER = /no account in service holding 'users:update'/;

describe('users-http v3: account guard on the lifecycle routes', function () {
  this.timeout(25000);

  let world: AdminWorld;

  const owned = ownedCache();

  before(() => {
    registerAdminWorld();
    owned.begin();
  });

  after(() => {
    owned.reset();
  });

  beforeEach(async () => {
    world = await bootAdminWorld();
    sinon.stub(DefaultQueueService.prototype, 'emit').returns(Promise.resolve(undefined));
    resetPasswordCalls();
    passLifecycleGates();
  });

  afterEach(() => {
    sinon.restore();
    owned.reset();
  });

  const admin = () => principalOf(ADMIN_UUID);
  const admin2 = () => principalOf(ADMIN2_UUID);
  /** USER may close accounts (users:delete) without being privileged (users:update). */
  const clerk = async () => {
    await seedRoles(USER_UUID, ['clerk']);
    return principalOf(USER_UUID);
  };
  const config = () => DI.get(Configuration)!;

  /** Every route the guard covers, run by `actor` against `target`. */
  const routes: Array<[string, (actor: Principal, target: string) => Promise<unknown>]> = [
    ['deactivate', (actor, target) => world.security.deactivateUser(actor, target, NO_REQUEST)],
    ['ban', (actor, target) => world.security.banUser(actor, target, {} as any, NO_REQUEST)],
    ['delete', (actor, target) => world.users.removeUser(actor, target, NO_REQUEST)],
  ];

  /** Leaves `admin` as the only account holding `admin`; admin2 keeps an account with `user` that may still close accounts. */
  async function demoteSecondAdmin(): Promise<void> {
    await unseedRoles(ADMIN2_UUID, ['admin']);
    await seedRoles(ADMIN2_UUID, ['user', 'clerk']);
  }

  for (const [action, run] of routes) {
    describe(action, () => {
      it('refuses to take the last privileged account out of service', async () => {
        await demoteSecondAdmin();

        await expect(run(await admin2(), ADMIN_UUID)).to.be.rejectedWith(Forbidden, LAST_HOLDER);

        const kept = await User.query().where('Uuid', ADMIN_UUID).populate('Metadata').first();
        expect(kept, 'the last admin must not be deleted').to.exist;
        expect(kept!.IsActive).to.eq(true);
        expect(kept!.IsBanned).to.eq(false);
      });

      it('allows it while another active administrator remains', async () => {
        const result = await run(await admin(), ADMIN2_UUID);

        expect(result).to.be.instanceOf(Ok);
      });

      it('refuses the caller s own account', async () => {
        await expect(run(await admin(), ADMIN_UUID)).to.be.rejectedWith(Forbidden, new RegExp(`Cannot ${action} your own account`));
      });

      it('allows the caller s own account with preventSelfLockout off', async () => {
        config().set('authz.admin.guard.preventSelfLockout', false);

        const result = await run(await admin(), ADMIN_UUID);

        expect(result).to.be.instanceOf(Ok);
      });
    });
  }

  it('fails closed when a check is on but no privilegedPermission is configured', async () => {
    setPastSchema(config(), 'authz.admin.guard', { service: 'DefaultAdminGuard' });
    // The guard is a before hook: its AuthzConfigError (asserted on AccountStanding in account-guard-config.test.ts) fails the action closed.
    await expect(world.security.deactivateUser(await admin2(), ADMIN_UUID, NO_REQUEST)).to.be.rejectedWith(Forbidden).and.eventually.include({ error: 'action_refused', code: 'hook_error' });
  });

  it('answers ResourceNotFound when the target row to read again is gone', async () => {
    const standing = await DI.resolve(AccountStanding);
    await expect(standing.disableRefusal(await admin2(), { Uuid: '00000000-0000-4000-8000-000000000000' }, 'delete')).to.be.rejectedWith(ResourceNotFound, 'User not found');
  });

  it('keeps a check on for a non-boolean switch value', async () => {
    setPastSchema(config(), 'authz.admin.guard.preventSelfLockout', 0);
    await expect(world.security.deactivateUser(await admin(), ADMIN_UUID, NO_REQUEST)).to.be.rejectedWith(Forbidden, /your own account/);
  });

  it('does not count an inactive administrator as the remaining one', async () => {
    await User.update({ IsActive: false }).where({ Uuid: ADMIN2_UUID });

    await expect(world.security.deactivateUser(await clerk(), ADMIN_UUID, NO_REQUEST)).to.be.rejectedWith(Forbidden, LAST_HOLDER);
  });

  it('does not count a banned administrator as the remaining one', async () => {
    await ban(await byUuid(ADMIN2_UUID), 'test', 3600);

    await expect(world.security.banUser(await clerk(), ADMIN_UUID, {} as any, NO_REQUEST)).to.be.rejectedWith(Forbidden, LAST_HOLDER);
  });

  it('does not count a deleted administrator as the remaining one', async () => {
    await (await byUuid(ADMIN2_UUID)).destroy();

    await expect(world.users.removeUser(await clerk(), ADMIN_UUID, NO_REQUEST)).to.be.rejectedWith(Forbidden, LAST_HOLDER);
  });

  it('counts an administrator privileged through a role the target does not hold', async () => {
    await unseedRoles(ADMIN2_UUID, ['admin']);
    await seedRoles(ADMIN2_UUID, ['superadmin']);

    const result = await world.security.deactivateUser(await admin2(), ADMIN_UUID, NO_REQUEST);

    expect(result).to.be.instanceOf(Ok);
  });

  it('reads the target and the witnesses as SYSTEM', async () => {
    const authz = (await DI.resolve(AuthzService)) as AuthzService;
    const runAs = sinon.spy(authz, 'runAs');

    await world.security.deactivateUser(await admin(), ADMIN2_UUID, NO_REQUEST);

    expect(runAs.calledWith(SYSTEM, 'users-http-account-guard')).to.eq(true);
  });

  it('reads the target again under the identity a subclass gives asSystem()', async () => {
    const reader: Principal = { type: 'service', id: 'guard-reader', authenticated: true, source: 'service', attributes: {} };
    const authz = await DI.resolve<AuthzService>(AuthzService);
    class ReaderStanding extends AccountStanding {
      protected override asSystem<T>(work: () => Promise<T>): Promise<T> {
        return authz.runAs(reader, 'guard-reader', work);
      }
    }
    const standing = await DI.resolve(ReaderStanding);
    const runAs = sinon.spy(authz, 'runAs');

    // Without the privilege no witness is searched, so the target is the only row read.
    expect(await standing.disableRefusal(await admin(), { Uuid: USER_UUID }, 'delete')).to.eq(null);

    expect(runAs.calledWith(reader, 'guard-reader')).to.eq(true);
    expect(runAs.calledWith(SYSTEM, 'users-http-account-guard')).to.eq(false);
  });

  it('does not count a conditional grant of the privilege as holding it', async () => {
    await unseedRoles(ADMIN2_UUID, ['admin']);
    await unseedRoles(ADMIN_UUID, ['admin']);
    await seedRoles(USER_UUID, ['self-editor']);
    await seedRoles(ADMIN_UUID, ['clerk']);

    // Were self-editor's `users:update` on its own record privileged, nobody else holds it and this would be refused.
    const result = await world.security.deactivateUser(await admin(), USER_UUID, NO_REQUEST);

    expect(result).to.be.instanceOf(Ok);
  });

  it('lets an account without the privilege go even when it is the last of its kind', async () => {
    const result = await world.security.deactivateUser(await admin(), USER_UUID, NO_REQUEST);

    expect(result).to.be.instanceOf(Ok);
  });

  it('allows the last privileged account to go with preventLastPrivilegedRemoval off', async () => {
    await demoteSecondAdmin();
    config().set('authz.admin.guard.preventLastPrivilegedRemoval', false);

    const result = await world.security.deactivateUser(await admin2(), ADMIN_UUID, NO_REQUEST);

    expect(result).to.be.instanceOf(Ok);
  });

  it('refuses a request without a caller', async () => {
    await expect(world.security.deactivateUser(undefined as any, USER_UUID, NO_REQUEST)).to.be.rejectedWith(Forbidden);

    expect((await byUuid(USER_UUID)).IsActive).to.eq(true);
  });

  // AccountGuard decides a demotion before AuthzAdmin sees the batch; LAST_HOLDER is its refusal, not AuthzAdmin's last_holder.
  describe('role replacement (PATCH)', () => {
    /** USER may manage assignments and update the first administrator's record, and does not hold `users:update` on every user. */
    async function manager(): Promise<Principal> {
      await seedRoles(USER_UUID, ['role-manager', 'admin-editor']);
      return principalOf(USER_UUID);
    }

    const outOfService: Array<[string, () => Promise<unknown>]> = [
      ['deactivated', async () => User.update({ IsActive: false }).where({ Uuid: ADMIN2_UUID })],
      ['soft-deleted', async () => (await byUuid(ADMIN2_UUID)).destroy()],
      ['banned', async () => ban(await byUuid(ADMIN2_UUID), 'test', 3600)],
    ];

    for (const [state, takeOut] of outOfService) {
      it(`refuses to take admin from the last active administrator, the other one ${state}`, async () => {
        await takeOut();

        await expect(world.users.updateUser(await manager(), ADMIN_UUID, { Role: ['user'] } as any, undefined as any)).to.be.rejectedWith(Forbidden, LAST_HOLDER);

        expect(await globalRolesOf(ADMIN_UUID)).to.deep.eq(['admin']);
      });
    }

    it('takes admin while another active administrator remains', async () => {
      const result = await world.users.updateUser(await admin2(), ADMIN_UUID, { Role: ['user'] } as any, undefined as any);

      expect(result).to.be.instanceOf(Ok);
      expect(await globalRolesOf(ADMIN_UUID)).to.deep.eq(['user']);
    });

    it('takes a role while a kept role still gives the privilege', async () => {
      config().set('authz.admin.guard.preventSelfLockout', false);
      await seedRoles(ADMIN_UUID, ['superadmin']);
      await User.update({ IsActive: false }).where({ Uuid: ADMIN2_UUID });

      await world.users.updateUser(await admin(), ADMIN_UUID, { Role: ['superadmin'] } as any, undefined as any);

      expect(await globalRolesOf(ADMIN_UUID)).to.deep.eq(['superadmin']);
    });

    it('refuses an administrator removing its own privilege', async () => {
      await expect(world.users.updateUser(await admin(), ADMIN_UUID, { Role: ['user'] } as any, undefined as any)).to.be.rejectedWith(Forbidden, /your own account/);

      expect(await globalRolesOf(ADMIN_UUID)).to.deep.eq(['admin']);
    });

    it('refuses the last active administrator demoting itself with preventSelfLockout off', async () => {
      config().set('authz.admin.guard.preventSelfLockout', false);
      await User.update({ IsActive: false }).where({ Uuid: ADMIN2_UUID });

      await expect(world.users.updateUser(await admin(), ADMIN_UUID, { Role: ['user'] } as any, undefined as any)).to.be.rejectedWith(Forbidden, LAST_HOLDER);

      expect(await globalRolesOf(ADMIN_UUID)).to.deep.eq(['admin']);
    });
  });
});
