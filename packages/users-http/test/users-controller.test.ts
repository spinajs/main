import 'mocha';
import { expect } from 'chai';
import sinon from 'sinon';
import { DateTime } from 'luxon';

import { DI } from '@spinajs/di';
import { Configuration } from '@spinajs/configuration';
import { renderTemplate } from '@spinajs/log';
import { SortOrder } from '@spinajs/orm';
import { DefaultQueueService } from '@spinajs/queue';
import { Ok } from '@spinajs/http';
import { FreshAuth } from '@spinajs/authn-http';
import { SecretStore } from '@spinajs/authn/contracts';
import { MemorySecretStore, ScriptedActionHook } from '@spinajs/authn-testing';
import { Forbidden, InvalidArgument } from '@spinajs/exceptions';
import { PaginationDTO, IFilterRequest, FilterableLogicalOperators } from '@spinajs/orm-http';
import type { Sort } from '@spinajs/orm-http';
import { GLOBAL, SYSTEM } from '@spinajs/authz';
import type { Principal } from '@spinajs/authz';

import { NO_PASSWORD, User, UserCreated, USER_COMMON_METADATA } from '@spinajs/users';
import type { UserDraft } from '@spinajs/users';

import { Users } from '../src/admin/controllers/Users/Users.js';
import { Security } from '../src/admin/controllers/Users/Security.js';
import { Profile } from '../src/admin/controllers/Users/Profile.js';

import { globalAssignmentRoles, globalRolesOf, rootAdmin } from './support/authz-host.js';
import { testHasher } from './support/hasher.js';
import { ADMIN2_UUID, ADMIN_UUID, INACTIVE_UUID, USER_UUID, bootAdminWorld, byUuid, registerAdminWorld, signedInPrincipalOf } from './support/admin-world.js';
import { ownedCache } from './support/owned-cache.js';
import { NO_REQUEST, passLifecycleGates } from './support/lifecycle-gates.js';
import { withHook } from './support/hooks.js';
import { TestPasswordService, passwordCalls, resetPasswordCalls } from './support/password-service.js';

/**
 * Integration tests for the admin user-management controllers.
 *
 * Controllers are resolved through the real DI container and their handlers are
 * called directly against a real in-memory sqlite database with a real root authz
 * host (test/support/authz-host.ts). Route decorators (@CurrentPrincipal, @Param,
 * @Body, @Query ...) only shape how arguments are produced by the http layer, so the
 * arguments are supplied by hand here: the caller's principal and the addressed uuid.
 * Everything below the handler signature (the per-row decisions, user actions,
 * AuthzAdmin, ORM queries, dehydration, the account guard) is the real thing. Roles
 * are GLOBAL assignments.
 *
 * NOTE: calling handlers directly bypasses @Access and @Body validation, so a test
 * asserting "the DTO rejects X" would prove nothing here. Those live in the
 * route-contract suite and `v3/admin-access.test.ts` instead. The 3.0 role and
 * account guard cases are in `v3/`.
 */

/** Ok/Response keeps its payload and options protected — read them for assertions. */
const body = async <T = any>(r: any): Promise<T> => {
  const data = r.responseData;
  return Array.isArray(data) ? ((await Promise.all(data)) as any) : await data;
};
const headers = (r: any) => (r.options?.Headers ?? []) as Array<{ Name: string; Value: any }>;

const REFUSED = 'not-today';

const filterReq = (Column: string, Operator: string, Value: any): IFilterRequest => ({ filters: [{ Column, Operator, Value }], op: FilterableLogicalOperators.And }) as any;

/** What `@Sort` hands `list` when the request names no sort. */
const BY_CREATED: Sort<User> = { column: 'CreatedAt', order: SortOrder.DESC };

describe('Admin user controllers', function () {
  this.timeout(25000);

  let usersController: Users;
  let securityController: Security;
  let profileController: Profile;

  /** queue emit is stubbed everywhere — assertions read events from here */
  let emitStub: sinon.SinonStub;

  const owned = ownedCache();

  before(() => {
    registerAdminWorld();
    owned.begin();
  });

  after(() => {
    owned.reset();
  });

  beforeEach(async () => {
    const world = await bootAdminWorld();
    usersController = world.users;
    securityController = world.security;
    profileController = world.profile;

    emitStub = sinon.stub(DefaultQueueService.prototype, 'emit').returns(Promise.resolve(undefined));
  });

  afterEach(async () => {
    sinon.restore();
    owned.reset();
  });

  const admin = () => signedInPrincipalOf(ADMIN_UUID);

  describe('Users.list', () => {
    it('returns all users with the total count header', async () => {
      const result = await usersController.list(await admin(), BY_CREATED, []);

      expect(result).to.be.instanceOf(Ok);

      const data = await body<any[]>(result);
      expect(data).to.have.lengthOf(4);

      const total = headers(result).find((h) => h.Name === 'X-Total-Count');
      expect(total).to.be.not.undefined;
      expect(total!.Value).to.eq(4);
    });

    it('never exposes password hashes nor internal ids', async () => {
      const data = await body<any[]>(await usersController.list(await admin(), BY_CREATED, []));

      for (const u of data) {
        expect(u.Password, 'password hash leaked').to.be.undefined;
        expect(u.Id, 'internal id leaked').to.be.undefined;
        expect(u.Uuid).to.be.a('string');
      }
    });

    it('paginates', async () => {
      const page0 = await body<any[]>(await usersController.list(await admin(), BY_CREATED, [], new PaginationDTO({ page: 0, limit: 2 } as any)));
      const page1 = await body<any[]>(await usersController.list(await admin(), BY_CREATED, [], new PaginationDTO({ page: 1, limit: 2 } as any)));

      expect(page0).to.have.lengthOf(2);
      expect(page1).to.have.lengthOf(2);

      const seen = [...page0, ...page1].map((u: any) => u.Uuid);
      expect(new Set(seen).size, 'pages must not overlap').to.eq(4);
    });

    // Regression: take defaulted the page size to 10 while skip defaulted it to
    // 0, so `page` without `limit` always returned the first page.
    it('honours the page number when no limit is sent', async () => {
      const page0 = await body<any[]>(await usersController.list(await admin(), BY_CREATED, [], new PaginationDTO({ page: 0 } as any)));
      const page1 = await body<any[]>(await usersController.list(await admin(), BY_CREATED, [], new PaginationDTO({ page: 1 } as any)));

      expect(page0).to.have.lengthOf(4);
      expect(page1, 'second page of a 4 row table with the default size of 10 is empty').to.have.lengthOf(0);
    });

    it('orders by the requested column', async () => {
      const asc = await body<any[]>(await usersController.list(await admin(), { column: 'Login', order: SortOrder.ASC }, [], new PaginationDTO({ page: 0, limit: 10 } as any)));

      expect(asc.map((u: any) => u.Login)).to.deep.eq(['admin', 'admin2', 'inactive', 'user']);
    });

    it('includes the Metadata relation when asked to', async () => {
      const withMeta = await body<any[]>(await usersController.list(await admin(), BY_CREATED, ['Metadata']));
      const user = withMeta.find((u: any) => u.Login === 'user');

      expect(user.Metadata).to.be.an('array');
      expect(user.Metadata.map((m: any) => m.Key)).to.include.members(['user:niceName', 'user:phone']);
    });

    it('filters by login', async () => {
      const data = await body<any[]>(await usersController.list(await admin(), BY_CREATED, [], undefined, filterReq('Login', 'eq', 'user')));

      expect(data).to.have.lengthOf(1);
      expect(data[0].Login).to.eq('user');
    });

    it('filters by IsActive', async () => {
      const data = await body<any[]>(await usersController.list(await admin(), BY_CREATED, [], undefined, filterReq('IsActive', 'eq', false)));

      expect(data).to.have.lengthOf(1);
      expect(data[0].Login).to.eq('inactive');
    });

    it('filters by the user:niceName metadata column', async () => {
      const data = await body<any[]>(await usersController.list(await admin(), BY_CREATED, [], undefined, filterReq('user:niceName', 'eq', 'The Admin')));

      expect(data).to.have.lengthOf(1);
      expect(data[0].Login).to.eq('admin');
    });

    // The route's schema lets any value but an object reach the Role filter (it has no `value` schema), so these are
    // what a request can send.
    const roleLogins = async (Operator: string, Value: unknown) => (await body<{ Login: string }[]>(await usersController.list(await admin(), BY_CREATED, [], undefined, filterReq('Role', Operator, Value)))).map((u) => u.Login).sort();

    it('answers a Role filter whose value is no role name with InvalidArgument instead of listing every user', async () => {
      for (const operator of ['neq', 'nin-set', 'eq', 'in-set']) {
        for (const value of [null, '', '   ', 5, true, [null], ['admin', ''], []]) {
          let logins: string[] | undefined;
          let error: unknown;
          try {
            logins = await roleLogins(operator, value);
          } catch (err) {
            error = err;
          }

          expect(logins, `${operator} ${JSON.stringify(value)}`).to.eq(undefined);
          expect(error).to.be.instanceOf(InvalidArgument);
          expect((error as Error).message).to.eq(`Operator '${operator}' for column 'Role' takes one or more role names`);
        }
      }
    });

    it('filters by a valid role name with every Role operator, and by an unknown one', async () => {
      expect(await roleLogins('eq', 'admin')).to.deep.eq(['admin', 'admin2']);
      expect(await roleLogins('neq', 'admin')).to.deep.eq(['inactive', 'user']);
      expect(await roleLogins('in-set', ['admin'])).to.deep.eq(['admin', 'admin2']);
      expect(await roleLogins('nin-set', ['admin'])).to.deep.eq(['inactive', 'user']);
      expect(await roleLogins('eq', 'nosuchrole')).to.deep.eq([]);
      expect(await roleLogins('neq', 'nosuchrole')).to.deep.eq(['admin', 'admin2', 'inactive', 'user']);
    });

    it('matches a user:niceName like filter value literally, LIKE wildcards included', async () => {
      const logins = async (Operator: string, Value: string) => (await body<{ Login: string }[]>(await usersController.list(await admin(), BY_CREATED, [], undefined, filterReq('user:niceName', Operator, Value)))).map((u) => u.Login).sort();

      for (const operator of ['like', 'b-like', 'e-like']) {
        expect(await logins(operator, '%'), `${operator} %`).to.deep.eq([]);
        expect(await logins(operator, '_'), `${operator} _`).to.deep.eq([]);
      }
      expect(await logins('like', 'Admin')).to.deep.eq(['admin']);
    });

    it('reads user:niceName b-like as "ends with" and e-like as "begins with", like the model filter', async () => {
      const logins = async (Operator: string, Value: string) => (await body<{ Login: string }[]>(await usersController.list(await admin(), BY_CREATED, [], undefined, filterReq('user:niceName', Operator, Value)))).map((u) => u.Login).sort();

      expect(await logins('b-like', 'User')).to.deep.eq(['user']);
      expect(await logins('e-like', 'The')).to.deep.eq(['admin']);
      expect(await logins('e-like', 'User')).to.deep.eq([]);
    });

    it('caps the page size, so the endpoint cannot be turned into a table dump', async () => {
      const hash = await testHasher.hash('bulk1234');

      for (let i = 0; i < 101; i++) {
        await new User({
          Email: `bulk${i}@spinajs.pl`,
          Login: `bulk${i}`,
          Password: hash,
          IsActive: true,
        }).insert();
      }

      const data = await body<any[]>(await usersController.list(await admin(), BY_CREATED, [], new PaginationDTO({ page: 0, limit: 1000 } as any)));

      expect(data).to.have.lengthOf(100);
    });

    it('does not leak credential metadata through the listing either', async () => {
      const user = await byUuid(USER_UUID);
      user.Metadata[USER_COMMON_METADATA.USER_PWD_RESET_TOKEN] = 'a-token-worth-stealing';
      await user.Metadata.sync();

      const data = await body<any[]>(await usersController.list(await admin(), BY_CREATED, ['Metadata']));

      expect(JSON.stringify(data)).to.not.include('a-token-worth-stealing');
    });

    it('reports the filtered count, not the table count, in X-Total-Count', async () => {
      const result = await usersController.list(await admin(), BY_CREATED, [], undefined, filterReq('IsActive', 'eq', true));

      const total = headers(result).find((h) => h.Name === 'X-Total-Count');
      expect(total!.Value).to.eq(3);
    });

    it('filters accounts that never logged in', async () => {
      const user = await byUuid(USER_UUID);
      user.LastLoginAt = DateTime.now();
      await user.update();

      const never = await body<any[]>(await usersController.list(await admin(), BY_CREATED, [], undefined, filterReq('LastLoginAt', 'isnull', null)));
      expect(never.map((u: any) => u.Login).sort()).to.deep.eq(['admin', 'admin2', 'inactive']);

      const ever = await body<any[]>(await usersController.list(await admin(), BY_CREATED, [], undefined, filterReq('LastLoginAt', 'notnull', null)));
      expect(ever.map((u: any) => u.Login)).to.deep.eq(['user']);
    });

    it('lists soft-deleted accounts when the request filters on DeletedAt', async () => {
      passLifecycleGates();
      await usersController.removeUser(await admin(), USER_UUID, NO_REQUEST);

      const live = await usersController.list(await admin(), BY_CREATED, []);
      expect((await body<any[]>(live)).map((u: any) => u.Login)).to.not.include('user');

      const deleted = await usersController.list(await admin(), BY_CREATED, [], undefined, filterReq('DeletedAt', 'notnull', null));
      const data = await body<any[]>(deleted);
      expect(data.map((u: any) => u.Login)).to.deep.eq(['user']);
      expect(data[0].DeletedAt).to.be.a('string');
      expect(headers(deleted).find((h) => h.Name === 'X-Total-Count')!.Value).to.eq(1);
    });
  });

  describe('Users.getSingleUser / getByLogin', () => {
    it('returns the user without password or internal id', async () => {
      const data = await body<any>(await usersController.getSingleUser(await admin(), USER_UUID, []));

      expect(data.Uuid).to.eq(USER_UUID);
      expect(data.Login).to.eq('user');
      expect(data.Password).to.be.undefined;
      expect(data.Id).to.be.undefined;
    });

    it('returns metadata of the user when the relation is populated', async () => {
      const data = await body<any>(await usersController.getByLogin(await admin(), 'user', ['Metadata']));

      expect(data.Metadata.map((m: any) => m.Key)).to.include('user:niceName');
    });

    /**
     * Regression, and the reason this route needed a permission decorator at all:
     * `user:pwd_reset:token` is redeemable at the PUBLIC reset endpoint, so a
     * user record that carries it back to a client is an account takeover.
     */
    it('never returns credential-bearing metadata', async () => {
      const user = await byUuid(USER_UUID);
      user.Metadata[USER_COMMON_METADATA.USER_PWD_RESET_TOKEN] = 'a-token-worth-stealing';
      user.Metadata[USER_COMMON_METADATA.USER_LOGIN_LOCKED_UNTIL] = '2030-01-01T00:00:00.000Z';
      user.Metadata[USER_COMMON_METADATA.USER_BAN_IS_BANNED] = true;
      await user.Metadata.sync();

      const data = await body<any>(await usersController.getSingleUser(await admin(), USER_UUID, ['Metadata']));
      const keys = data.Metadata.map((m: any) => m.Key);

      expect(keys, 'reset token must never be dehydrated').to.not.include(USER_COMMON_METADATA.USER_PWD_RESET_TOKEN);
      expect(keys).to.not.include(USER_COMMON_METADATA.USER_LOGIN_LOCKED_UNTIL);
      expect(keys).to.not.include(USER_COMMON_METADATA.USER_BAN_IS_BANNED);
      expect(keys, 'ordinary metadata still travels').to.include('user:niceName');
      expect(JSON.stringify(data)).to.not.include('a-token-worth-stealing');
    });
  });

  describe('Users.addUser', () => {
    it('creates an inactive user with the requested role', async () => {
      const result = await usersController.addUser(await admin(), { Login: 'newbie', Email: 'newbie@spinajs.pl', Role: 'user' } as any);

      expect(result).to.be.instanceOf(Ok);

      const created = await User.query().whereLogin('newbie').firstOrFail();
      expect(created.Email).to.eq('newbie@spinajs.pl');
      expect(await globalRolesOf(created.Uuid)).to.include('user');
      expect(created.IsActive, 'new accounts must not be active before confirmation').to.eq(false);
      expect(created.Uuid).to.be.a('string');
    });

    /**
     * Roles are typically switchable profiles one person may legitimately hold
     * several of (a seller working for two companies, an administrator who also
     * edits content), so creation takes a list, granted in one batch.
     */
    it('creates a user holding every role of a list', async () => {
      await usersController.addUser(await admin(), { Login: 'multi', Email: 'multi@spinajs.pl', Role: ['user', 'guest'] } as any);

      const created = await User.query().whereLogin('multi').firstOrFail();
      expect(await globalRolesOf(created.Uuid)).to.have.members(['user', 'guest']);
    });

    it('still accepts a single role name', async () => {
      await usersController.addUser(await admin(), { Login: 'single', Email: 'single@spinajs.pl', Role: 'user' } as any);

      expect(await globalRolesOf((await User.query().whereLogin('single').firstOrFail()).Uuid)).to.deep.equal(['user']);
    });

    // A duplicate would be granted twice in one batch.
    it('trims and de-duplicates the list', async () => {
      await usersController.addUser(await admin(), { Login: 'dedup', Email: 'dedup@spinajs.pl', Role: ['user', ' user ', 'guest'] } as any);

      expect(await globalAssignmentRoles((await User.query().whereLogin('dedup').firstOrFail()).Uuid)).to.have.members(['user', 'guest']);
    });

    // Regression, reported from production:
    //   "Error in controller POST at path /api/users Exception:
    //    users.actions.create.beforeCreate should not be null, undefined or empty"
    // The create action read its middleware lists through a non-nil-checked
    // config helper, so the shipped default (an empty list) — and any app that
    // never declares `users.actions` — made every single user creation fail.
    it('creates a user even though no users.actions config is declared', async () => {
      const config = DI.get(Configuration)!;
      config.set('users.actions', undefined);

      const result = await usersController.addUser(await admin(), { Login: 'nomiddleware', Email: 'nomiddleware@spinajs.pl', Role: 'user' } as any);

      expect(result).to.be.instanceOf(Ok);
      const created = await User.query().whereLogin('nomiddleware').firstOrFail();
      expect(created.Email).to.eq('nomiddleware@spinajs.pl');
    });

    // D17: the create middleware is gone; a config that still names it changes nothing.
    it('ignores a legacy create middleware config', async () => {
      const config = DI.get(Configuration)!;
      const legacy = sinon.spy((u: User) => u);
      config.set('users.actions.create.beforeCreate', [legacy]);
      config.set('users.actions.create.afterCreate', [legacy]);

      const result = await usersController.addUser(await admin(), { Login: 'emptymw', Email: 'emptymw@spinajs.pl', Role: 'user' } as any);

      expect(result).to.be.instanceOf(Ok);
      expect(await User.query().whereLogin('emptymw').firstOrFail()).to.be.not.null;
      expect(legacy.callCount).to.eq(0);
      config.set('users.actions', undefined);
    });

    it('runs a users.create before hook', async () => {
      const hook = new ScriptedActionHook();
      hook.tamper('users.create', (input) => {
        (input.user as UserDraft).IsActive = true;
      });

      await withHook(hook, async () => usersController.addUser(await admin(), { Login: 'premade', Email: 'premade@spinajs.pl', Role: 'user' } as any));

      const created = await User.query().whereLogin('premade').firstOrFail();
      expect(created.IsActive).to.eq(true);
      expect(hook.calls('users.create').map((c) => c.phase)).to.deep.eq(['before', 'after']);
    });

    it('answers a refused users.create with 403 action_refused and its code, and creates nothing', async () => {
      const hook = new ScriptedActionHook();
      hook.refuse('users.create', REFUSED);

      // No Role: the grant dry run of this suite refuses the admin before any hook runs.
      const err = await withHook(hook, async () => usersController.addUser(await admin(), { Login: 'refusedadd', Email: 'refusedadd@spinajs.pl' } as any).catch((e: unknown) => e));

      expect(err).to.be.instanceOf(Forbidden);
      expect(err).to.include({ error: 'action_refused', code: REFUSED });
      expect(await User.query().withDeleted().whereLogin('refusedadd').first()).to.not.exist;
    });

    it('never returns the generated temporary password nor the hash', async () => {
      const result = await usersController.addUser(await admin(), { Login: 'secret', Email: 'secret@spinajs.pl', Role: 'user' } as any);
      const data = await body<any>(result);

      expect(data.Password, 'password must never travel back to the client').to.be.undefined;
      expect(JSON.stringify(data)).to.not.include('Password');
    });

    // users no longer generates a password: the account holds the no-password marker until the owner redeems the invite.
    it('stores no password, never one in plain text', async () => {
      await usersController.addUser(await admin(), { Login: 'hashed', Email: 'hashed@spinajs.pl', Role: 'user' } as any);

      const created = await User.query().whereLogin('hashed').firstOrFail();
      expect(created.Password).to.eq(NO_PASSWORD);
    });

    it('attaches metadata passed in the request', async () => {
      await usersController.addUser(await admin(), {
        Login: 'metauser',
        Email: 'metauser@spinajs.pl',
        Role: 'user',
        Metadata: { 'user:niceName': 'Meta User', 'user:phone': '555000555' },
      } as any);

      const created = await User.query().whereLogin('metauser').populate('Metadata').firstOrFail();
      expect(created.Metadata['user:niceName']).to.eq('Meta User');
      expect(created.Metadata['user:phone']).to.eq('555000555');
    });

    it('refuses metadata keys that decide account access', async () => {
      await expect(
        usersController.addUser(await admin(), {
          Login: 'planted',
          Email: 'planted@spinajs.pl',
          Role: 'user',
          Metadata: { [USER_COMMON_METADATA.USER_PWD_RESET_TOKEN]: 'known-token' },
        } as any),
      ).to.be.rejectedWith(/Protected metadata keys cannot be set directly/);

      expect(await User.query().whereLogin('planted').first()).to.not.exist;
    });

    // The metadata relation matches keys as GLOBS, so `*` is not a key — it is
    // "every key", including the protected ones filtered above.
    it('refuses glob metadata keys', async () => {
      await expect(
        usersController.addUser(await admin(), {
          Login: 'globber',
          Email: 'globber@spinajs.pl',
          Role: 'user',
          Metadata: { '*': 'overwritten' },
        } as any),
      ).to.be.rejectedWith(/Protected metadata keys cannot be set directly/);
    });

    it('emits the UserCreated event', async () => {
      await usersController.addUser(await admin(), { Login: 'evented', Email: 'evented@spinajs.pl', Role: 'user' } as any);

      const events = emitStub.getCalls().map((c) => c.args[0]);
      expect(events.some((e) => e instanceof UserCreated)).to.be.true;
    });

    it('rejects a duplicated email with a conflict, not a driver error', async () => {
      await expect(usersController.addUser(await admin(), { Login: 'other', Email: 'user@spinajs.pl', Role: 'user' } as any)).to.be.rejectedWith(/already in use/);
    });

    it('rejects a duplicated login with a conflict, not a driver error', async () => {
      await expect(usersController.addUser(await admin(), { Login: 'user', Email: 'other@spinajs.pl', Role: 'user' } as any)).to.be.rejectedWith(/already in use/);
    });

    /**
     * The message alone says something clashed, never WHICH field — a form
     * receiving only that can do nothing but show a banner. `parameter` carries
     * the same ajv-shaped per-field detail a schema rejection does, and
     * `__handle_error__` spreads the exception's own enumerable properties into
     * the body, so it survives the trip to the client.
     */
    it('names the clashing field in the conflict, in the ajv shape a schema rejection uses', async () => {
      const error = await usersController.addUser(await admin(), { Login: 'other', Email: 'user@spinajs.pl', Role: 'user' } as any).catch((e: any) => e);

      expect(error.parameter).to.be.an('array').with.lengthOf(1);
      expect(error.parameter[0]).to.include({ instancePath: '/Email', keyword: 'duplicate' });
      expect(error.parameter[0].params).to.deep.equal({ field: 'Email' });
    });

    it('names both fields when the login and the email are each taken', async () => {
      const error = await usersController.addUser(await admin(), { Login: 'user', Email: 'user@spinajs.pl', Role: 'user' } as any).catch((e: any) => e);

      expect(error.parameter.map((p: any) => p.instancePath)).to.have.members(['/Login', '/Email']);
    });

    it('rejects a malformed email', async () => {
      await expect(usersController.addUser(await admin(), { Login: 'bademail', Email: 'not-an-email', Role: 'user' } as any)).to.be.rejected;
    });

    // A soft-deleted row keeps its place in the unique indexes, so reusing its
    // login is a conflict rather than a fresh registration — and used to be a
    // driver error instead of one.
    it('reports a conflict for a login held by a soft-deleted account', async () => {
      passLifecycleGates();
      await usersController.removeUser(await admin(), USER_UUID, NO_REQUEST);

      await expect(usersController.addUser(await admin(), { Login: 'user', Email: 'reused@spinajs.pl', Role: 'user' } as any)).to.be.rejectedWith(/already in use/);
    });
  });

  describe('Users.updateUser', () => {
    let freshAuth: sinon.SinonStub;

    // Handlers called directly have no request; fresh auth for e-mail and login changes is pinned over http (identity-change-guard).
    beforeEach(() => {
      freshAuth = sinon.stub(FreshAuth.prototype, 'execute').resolves();
    });

    it('updates login, email and role', async () => {
      const result = await usersController.updateUser(await admin(), USER_UUID, { Login: 'renamed', Email: 'renamed@spinajs.pl', Role: 'admin' } as any, undefined as any);
      expect(result).to.be.instanceOf(Ok);
      expect(freshAuth.calledOnce, 'an e-mail or login change of another account asks fresh auth').to.eq(true);

      const updated = await byUuid(USER_UUID);
      expect(updated.Login).to.eq('renamed');
      expect(updated.Email).to.eq('renamed@spinajs.pl');
      expect(await globalRolesOf(USER_UUID)).to.deep.eq(['admin']);
    });

    it('drops reauthPassword from the DTO, so no later code can copy it into the model', async () => {
      for (const data of [{ Email: 'reauth@spinajs.pl', reauthPassword: 'secret' }, { Role: ['user'], reauthPassword: 'secret' }]) {
        await usersController.updateUser(await admin(), USER_UUID, data as any, undefined as any);
        expect(data).to.not.have.property('reauthPassword');
      }
    });

    it('replaces the whole role list when one is sent', async () => {
      await usersController.updateUser(await admin(), USER_UUID, { Role: ['user', 'guest'] } as any, undefined as any);

      expect(await globalRolesOf(USER_UUID)).to.have.members(['user', 'guest']);
      expect(freshAuth.called, 'a role-only change needs no fresh auth').to.eq(false);
    });

    // The list is a REPLACEMENT, so dropping an entry is a revocation.
    it('revokes the roles a shorter list leaves out', async () => {
      await usersController.updateUser(await admin(), USER_UUID, { Role: ['user', 'guest'] } as any, undefined as any);

      await usersController.updateUser(await admin(), USER_UUID, { Role: ['guest'] } as any, undefined as any);

      expect(await globalRolesOf(USER_UUID)).to.deep.equal(['guest']);
    });

    it('keeps existing values for fields that are not sent', async () => {
      await usersController.updateUser(await admin(), USER_UUID, { Login: 'onlylogin' } as any, undefined as any);

      const updated = await byUuid(USER_UUID);
      expect(updated.Login).to.eq('onlylogin');
      expect(updated.Email, 'email must survive a partial update').to.eq('user@spinajs.pl');
      expect(await globalRolesOf(USER_UUID), 'role must survive a partial update').to.deep.eq(['user']);
    });

    it('rejects a login already taken by another account', async () => {
      await expect(usersController.updateUser(await admin(), USER_UUID, { Login: 'admin' } as any, undefined as any)).to.be.rejectedWith(/already in use/);
    });

    it('accepts a no-op update to the account s own login', async () => {
      const result = await usersController.updateUser(await admin(), USER_UUID, { Login: 'user', Email: 'user@spinajs.pl' } as any, undefined as any);
      expect(result).to.be.instanceOf(Ok);
    });

    it('does not touch other users', async () => {
      await usersController.updateUser(await admin(), USER_UUID, { Login: 'renamed' } as any, undefined as any);

      const adminUser = await byUuid(ADMIN_UUID);
      expect(adminUser.Login).to.eq('admin');
    });

    describe('a changed e-mail', () => {
      const VERIFIED_AT = DateTime.fromISO('2026-10-21T09:15:00Z');

      beforeEach(resetPasswordCalls);

      const verify = async () => {
        const u = await byUuid(USER_UUID);
        u.EmailVerifiedAt = VERIFIED_AT;
        await u.update();
      };
      const patch = async (data: Parameters<Users['updateUser']>[2]) => usersController.updateUser(await admin(), USER_UUID, data, NO_REQUEST);
      const asked = () => passwordCalls.filter((c) => c.method === 'requestVerification').map((c) => c.id);

      it('is unverified, and its new address is mailed a verify link when the old one was verified', async () => {
        await verify();
        await patch({ Email: 'moved@spinajs.pl' });

        expect((await byUuid(USER_UUID)).EmailVerifiedAt).to.not.be.ok;
        expect(asked()).to.deep.eq([{ type: 'user', id: USER_UUID }]);
      });

      it('of a never verified account asks for a verify link only when logins need a verified address', async () => {
        await patch({ Email: 'moved@spinajs.pl' });
        expect(asked()).to.deep.eq([]);

        DI.get(Configuration)!.set('authn.login.requireVerifiedAddress', true);
        await patch({ Email: 'moved-again@spinajs.pl' });
        expect(asked()).to.deep.eq([{ type: 'user', id: USER_UUID }]);
      });

      it('is what asks for the verify link: a login or role change never does', async () => {
        await verify();
        await patch({ Login: 'renamed', Email: 'user@spinajs.pl', Role: ['user', 'guest'] });

        expect(asked()).to.deep.eq([]);
        expect((await byUuid(USER_UUID)).EmailVerifiedAt?.toMillis()).to.eq(VERIFIED_AT.toMillis());
      });

      it('stays stored when the verify link cannot be requested', async () => {
        await verify();
        sinon.stub(TestPasswordService.prototype, 'requestVerification').rejects(new Error('mail down'));

        expect(await patch({ Email: 'moved@spinajs.pl' })).to.be.instanceOf(Ok);
        expect((await byUuid(USER_UUID)).Email).to.eq('moved@spinajs.pl');
      });

      it('logs a throttled verify link with the wait, and not the address', async () => {
        await verify();
        sinon.stub(TestPasswordService.prototype, 'requestVerification').resolves({ status: 'throttled', retryAfterSeconds: 42 });
        const warn = sinon.stub((usersController as unknown as { Log: { warn: (fields: Record<string, unknown>, template: string) => void } }).Log, 'warn');

        expect(await patch({ Email: 'moved@spinajs.pl' })).to.be.instanceOf(Ok);

        expect(warn.callCount).to.eq(1);
        const [fields, template] = warn.args[0];
        const logged = renderTemplate(template, fields);
        expect(logged).to.contain(USER_UUID).and.to.contain('42');
        expect(JSON.stringify(warn.args[0])).to.not.contain('@spinajs.pl');
      });

      it('that is put back voids the secrets mailed to the new address meanwhile', async () => {
        DI.register(MemorySecretStore).as(SecretStore);
        try {
          const ref = { type: 'user', id: USER_UUID };
          const secrets = await DI.resolve<SecretStore>(SecretStore);
          const authz = await rootAdmin();
          const execute = authz.execute.bind(authz);
          let mailed = '';
          sinon.stub(authz, 'execute').callsFake(async (actor, commands, opts) => {
            if (opts?.dryRun) return execute(actor, commands, opts);
            mailed = await secrets.issue(ref, 'reset', 600);
            throw new Error('role store down');
          });

          await expect(patch({ Email: 'moved@spinajs.pl', Role: ['user', 'guest'] })).to.be.rejectedWith('role store down');

          expect(mailed).to.not.eq('');
          expect(await secrets.redeem(ref, 'reset', mailed)).to.eq(false);
        } finally {
          DI.unregister(MemorySecretStore);
        }
      });

      it('is put back, the verified mark included, when the role batch fails after the row was written', async () => {
        await verify();
        const authz = await rootAdmin();
        const execute = authz.execute.bind(authz);
        sinon.stub(authz, 'execute').callsFake(async (actor, commands, opts) => {
          if (opts?.dryRun) return execute(actor, commands, opts);
          throw new Error('role store down');
        });

        await expect(patch({ Login: 'renamed', Email: 'moved@spinajs.pl', Role: ['user', 'guest'] })).to.be.rejectedWith('role store down');

        const now = await byUuid(USER_UUID);
        expect(now.Login).to.eq('user');
        expect(now.Email).to.eq('user@spinajs.pl');
        expect(now.EmailVerifiedAt?.toMillis()).to.eq(VERIFIED_AT.toMillis());
        expect(asked()).to.deep.eq([]);
      });
    });

    describe('users.update hooks', () => {
      const patchLogin = (login: string) => {
        const hook = new ScriptedActionHook();
        hook.tamper('users.update', (input) => {
          (input.data as { Login?: string }).Login = login;
        });
        return hook;
      };

      it('runs the hooks: a hook can change data', async () => {
        const hook = patchLogin('hooked');
        await withHook(hook, async () => usersController.updateUser(await admin(), USER_UUID, { Login: 'renamed' } as any, undefined as any));

        expect((await byUuid(USER_UUID)).Login).to.eq('hooked');
        expect(hook.calls('users.update').map((c) => c.phase)).to.deep.eq(['before', 'after']);
      });

      it('checks the login a hook set against the other accounts', async () => {
        const hook = patchLogin('admin');
        const err = await withHook(hook, async () => usersController.updateUser(await admin(), USER_UUID, { Login: 'renamed' } as any, undefined as any).catch((e: unknown) => e));

        expect(err).to.be.instanceOf(Error).and.have.property('message').that.matches(/already in use/);
        expect((await byUuid(USER_UUID)).Login).to.eq('user');
      });

      it('answers a refusal with 403 action_refused and its code, and changes nothing', async () => {
        const hook = new ScriptedActionHook();
        hook.refuse('users.update', REFUSED);
        const err = await withHook(hook, async () => usersController.updateUser(await admin(), USER_UUID, { Login: 'renamed' } as any, undefined as any).catch((e: unknown) => e));

        expect(err).to.be.instanceOf(Forbidden);
        expect(err).to.include({ error: 'action_refused', code: REFUSED });
        expect((await byUuid(USER_UUID)).Login).to.eq('user');
      });
    });
  });

  describe('Users.removeUser / restoreUser', () => {
    beforeEach(passLifecycleGates);

    it('soft deletes the account', async () => {
      const result = await usersController.removeUser(await admin(), USER_UUID, NO_REQUEST);
      expect(result).to.be.instanceOf(Ok);

      const deleted = await User.query().withDeleted().where('Uuid', USER_UUID).first();
      expect(deleted!.DeletedAt, 'row must be kept and stamped').to.be.not.null;
      expect(await User.query().where('Uuid', USER_UUID).first(), 'deleted rows must be invisible to ordinary queries').to.not.exist;
    });

    it('restores a deleted account without activating it', async () => {
      await usersController.removeUser(await admin(), INACTIVE_UUID, NO_REQUEST);

      const result = await usersController.restoreUser(await admin(), INACTIVE_UUID);
      expect(result).to.be.instanceOf(Ok);

      const restored = await byUuid(INACTIVE_UUID);
      expect(restored.DeletedAt).to.be.null;
      expect(restored.IsActive, 'restoring is not activating').to.eq(false);
    });

    it('refuses to restore an account that is not deleted', async () => {
      await expect(usersController.restoreUser(await admin(), USER_UUID)).to.be.rejectedWith(/is not deleted/);
    });

    it('reports a not found for a uuid that does not exist', async () => {
      await expect(usersController.restoreUser(await admin(), '11111111-2222-4222-8222-333333333333')).to.be.rejectedWith(/not found/);
    });

    it('restores for a service principal that holds users:delete on every user, and records it as the actor', async () => {
      await usersController.removeUser(await admin(), INACTIVE_UUID, NO_REQUEST);
      const service: Principal = { type: 'service', id: 'svc', authenticated: true, source: 'service', attributes: {} };
      const [granted] = await (await rootAdmin()).execute(SYSTEM, [{ kind: 'assignment.grant', subject: { type: 'service', id: 'svc' }, role: 'clerk', scope: GLOBAL }], { reason: 'test seed' });
      expect(granted.ok, 'the service holds users:delete').to.eq(true);
      const seen = new ScriptedActionHook();

      const result = await withHook(seen, () => usersController.restoreUser(service, INACTIVE_UUID));

      expect(result).to.be.instanceOf(Ok);
      expect((await byUuid(INACTIVE_UUID)).DeletedAt).to.be.null;
      const [before] = seen.calls('users.restore');
      expect((before.input as { actor: Principal }).actor).to.include({ type: 'service', id: 'svc' });
    });

    it('refuses to restore for a service without users:delete and a missing caller', async () => {
      await usersController.removeUser(await admin(), INACTIVE_UUID, NO_REQUEST);
      const callers: [string, Principal | undefined][] = [
        ['a service without a grant', { type: 'service', id: 'svc', authenticated: true, source: 'service', attributes: {} }],
        ['no caller', undefined],
      ];

      for (const [who, caller] of callers) {
        await expect(usersController.restoreUser(caller as Principal, INACTIVE_UUID), who).to.be.rejectedWith(Forbidden);
      }
      expect((await User.query().withDeleted().where('Uuid', INACTIVE_UUID).firstOrFail()).DeletedAt).to.be.ok;
    });

    it('refuses to delete the caller s own account', async () => {
      const actor = await admin();

      await expect(usersController.removeUser(actor, ADMIN_UUID, NO_REQUEST)).to.be.rejectedWith(/your own account/);
    });
  });

  describe('Account guard', () => {
    beforeEach(passLifecycleGates);

    it('allows removing an administrator while another one remains', async () => {
      const result = await securityController.deactivateUser(await admin(), ADMIN2_UUID, NO_REQUEST);
      expect(result).to.be.instanceOf(Ok);
    });
  });

  describe('refused users actions', () => {
    beforeEach(passLifecycleGates);

    const refused = async (action: string, call: () => Promise<unknown>) => {
      const hook = new ScriptedActionHook();
      hook.refuse(action, REFUSED);
      const err = await withHook(hook, () => call().catch((e: unknown) => e));
      expect(err, action).to.be.instanceOf(Forbidden);
      expect(err, action).to.include({ error: 'action_refused', code: REFUSED });
    };

    it('deactivate, activate, ban, unban, delete and restore answer 403 action_refused with the code, and change nothing', async () => {
      await refused('users.deactivate', async () => securityController.deactivateUser(await admin(), USER_UUID, NO_REQUEST));
      expect((await byUuid(USER_UUID)).IsActive).to.eq(true);

      await refused('users.activate', async () => securityController.activateUser(await admin(), INACTIVE_UUID));
      expect((await byUuid(INACTIVE_UUID)).IsActive).to.eq(false);

      await refused('users.ban', async () => securityController.banUser(await admin(), USER_UUID, { reason: 'spam', duration: 3600 }, NO_REQUEST));
      expect((await byUuid(USER_UUID)).IsBanned).to.eq(false);

      await securityController.banUser(await admin(), USER_UUID, { reason: 'spam', duration: 3600 }, NO_REQUEST);
      await refused('users.unban', async () => securityController.unbanUser(await admin(), USER_UUID));
      expect((await byUuid(USER_UUID)).IsBanned).to.eq(true);

      await refused('users.delete', async () => usersController.removeUser(await admin(), INACTIVE_UUID, NO_REQUEST));
      expect((await byUuid(INACTIVE_UUID)).DeletedAt).to.not.be.ok;

      await usersController.removeUser(await admin(), INACTIVE_UUID, NO_REQUEST);
      await refused('users.restore', async () => usersController.restoreUser(await admin(), INACTIVE_UUID));
      expect((await User.query().withDeleted().where('Uuid', INACTIVE_UUID).firstOrFail()).DeletedAt).to.be.ok;
    });
  });

  describe('Security', () => {
    beforeEach(passLifecycleGates);

    it('deactivates an active account', async () => {
      const result = await securityController.deactivateUser(await admin(), USER_UUID, NO_REQUEST);
      expect(result).to.be.instanceOf(Ok);

      expect((await byUuid(USER_UUID)).IsActive).to.eq(false);
    });

    it('refuses to deactivate the caller s own account', async () => {
      const actor = await admin();

      await expect(securityController.deactivateUser(actor, ADMIN_UUID, NO_REQUEST)).to.be.rejectedWith(/your own account/);
    });

    it('activates an inactive account', async () => {
      const result = await securityController.activateUser(await admin(), INACTIVE_UUID);
      expect(result).to.be.instanceOf(Ok);

      expect((await byUuid(INACTIVE_UUID)).IsActive).to.eq(true);
    });

    it('bans and unbans an account', async () => {
      const banned = await securityController.banUser(await admin(), USER_UUID, { reason: 'spam', duration: 3600 } as any, NO_REQUEST);
      expect(banned).to.be.instanceOf(Ok);

      let user = await byUuid(USER_UUID);
      expect(user.Metadata[USER_COMMON_METADATA.USER_BAN_IS_BANNED]).to.eq(true);
      expect(user.Metadata[USER_COMMON_METADATA.USER_BAN_REASON]).to.eq('spam');
      expect(user.IsBanned).to.eq(true);

      const unbanned = await securityController.unbanUser(await admin(), USER_UUID);
      expect(unbanned).to.be.instanceOf(Ok);

      user = await byUuid(USER_UUID);
      expect(user.Metadata[USER_COMMON_METADATA.USER_BAN_IS_BANNED]).to.be.null;
      expect(user.IsBanned).to.eq(false);
    });

    it('refuses to ban the caller s own account', async () => {
      const actor = await admin();

      await expect(securityController.banUser(actor, ADMIN_UUID, {} as any, NO_REQUEST)).to.be.rejectedWith(/your own account/);
    });
  });

  describe('Profile', () => {
    it('returns the profile of a user identified by login', async () => {
      const result = await profileController.getUserProfile(await admin(), 'user');
      const data = await body<any>(result);

      expect(result).to.be.instanceOf(Ok);
      expect(data).to.be.not.undefined;

      // Regression: the handler used to hand the pending promise to Ok, which
      // serialized as {} for every client.
      expect(data, 'the profile must be resolved, not a promise').to.not.be.an.instanceOf(Promise);
    });
  });
});
