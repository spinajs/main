import 'mocha';
import { expect } from 'chai';
import sinon from 'sinon';

import { ScriptedActionHook } from '@spinajs/authn-testing';
import { AuthzAdminFailure } from '@spinajs/authz';
import { DI } from '@spinajs/di';
import { Forbidden, InvalidArgument, ResourceDuplicated, ResourceNotFound } from '@spinajs/exceptions';
import { ActionHook, DefaultHooks, Hooks } from '@spinajs/hooks';
import { DefaultQueueService } from '@spinajs/queue';
import { User } from '@spinajs/users';

import { Users } from '../../src/admin/controllers/Users/Users.js';
import { refusalOf } from '../../src/services/actor.js';
import { globalRolesOf } from '../support/authz-host.js';
import { startUsersHttpApp, stopUsersHttpApp } from '../support/http-app.js';
import type { HttpClient, RoleDefs, UsersHttpApp } from '../support/http-app.js';

describe('users-http v3: a role change AuthzAdmin refuses', () => {
  it('becomes the exception of its status, and a crashed hook stays a server error', () => {
    const expected = { forbidden: Forbidden, 'hook:frozen': Forbidden, not_found: ResourceNotFound, conflict: ResourceDuplicated, unknown_role: InvalidArgument, invalid_batch: InvalidArgument };
    for (const [code, type] of Object.entries(expected)) expect(refusalOf(new AuthzAdminFailure(code, 'no')), code).to.be.instanceOf(type);
    expect(refusalOf(new AuthzAdminFailure('hook_error', 'no'))).to.eq(undefined);
  });

  describe('by an action hook', function () {
    this.timeout(120000);

    const hook = new ScriptedActionHook();
    const factory = () => hook;
    let app: UsersHttpApp;
    let admin: HttpClient;
    let target: User;

    const dropHooks = () => {
      DI.uncache(Hooks);
      DI.uncache(DefaultHooks);
    };

    before(async () => {
      sinon.stub(DefaultQueueService.prototype, 'emit').resolves(undefined);
      // Before the app boots: AuthzAdmin keeps the Hooks it resolved first.
      DI.register(factory).as(ActionHook);
      dropHooks();
      app = await startUsersHttpApp({
        controllers: [Users],
        roles: (shipped: RoleDefs): RoleDefs => ({ ...shipped, 'role-admin': { extends: ['admin'], grants: ['authz:assignments.manage'] }, helper: { grants: ['users:read'] } }),
      });
      admin = await app.signIn((await app.seedUser({ roles: ['role-admin'] })).Uuid);
      target = await app.seedUser({ roles: ['user'] });
    });

    after(async () => {
      await stopUsersHttpApp();
      DI.unregister(ActionHook, factory);
      dropHooks();
      sinon.restore();
    });

    afterEach(() => {
      hook.reset();
    });

    it('answers 403 when the hook refuses and changes nothing', async () => {
      hook.refuse('authz.admin.command', 'frozen');

      const patched = await admin.patch(`/users/${target.Uuid}`, { Login: 'renamed', Role: ['helper'] });
      expect(patched.status, patched.text).to.eq(403);
      expect(patched.body).to.include({ status: 403, detail: 'authz.admin.command refused: frozen', error: 'action_refused', code: 'frozen' });
      expect(await globalRolesOf(target.Uuid)).to.deep.eq(['user']);

      const created = await admin.post('/users', { Login: 'frozen-out', Email: 'frozen-out@spinajs.test', Role: ['user'] });
      expect(created.status, created.text).to.eq(403);
      expect(created.body).to.include({ error: 'action_refused', code: 'frozen' });
      expect(await User.query().where('Login', 'in', ['renamed', 'frozen-out']).first()).to.eq(undefined);
    });

    it('answers 500 when the hook crashes and changes nothing', async () => {
      hook.fail('authz.admin.command');

      const patched = await admin.patch(`/users/${target.Uuid}`, { Role: ['helper'] });
      expect(patched.status, patched.text).to.eq(500);
      expect(await globalRolesOf(target.Uuid)).to.deep.eq(['user']);
    });
  });
});
