import 'mocha';
import { expect } from 'chai';
import sinon from 'sinon';

import { Configuration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { DefaultQueueService } from '@spinajs/queue';
import { User } from '@spinajs/users';

import { Security } from '../../src/admin/controllers/Users/Security.js';
import { Users } from '../../src/admin/controllers/Users/Users.js';
import { globalRolesOf } from '../support/authz-host.js';
import { startUsersHttpApp, stopUsersHttpApp } from '../support/http-app.js';
import type { HttpClient, RoleDefs, UsersHttpApp } from '../support/http-app.js';

/** The app's `root` role is on no ladder: AuthzAdmin's own guard lets any holder of authz:assignments.manage take it away. */
describe('users-http v3: PATCH /users/:uuid takes away only roles the caller could grant', function () {
  this.timeout(120000);

  let app: UsersHttpApp;
  let asAdmin: HttpClient;
  let asRoot: HttpClient;
  let seq = 0;

  const holder = (...roles: string[]) => app.seedUser({ login: `holder-${++seq}`, roles });
  const replace = (client: HttpClient, user: User, roles: string[]) => client.patch(`/users/${user.Uuid}`, { Role: roles });

  before(async () => {
    sinon.stub(DefaultQueueService.prototype, 'emit').resolves(undefined);
    app = await startUsersHttpApp({
      controllers: [Users, Security],
      permissions: { 'secret:read': {} },
      roles: (shipped: RoleDefs): RoleDefs => ({
        ...shipped,
        'role-admin': { extends: ['admin'], grants: ['authz:assignments.manage'] },
        root: { extends: ['role-admin'], grants: ['secret:read'] },
        auditor: { grants: ['secret:read'] },
        helper: { grants: ['users:read'] },
        retired: {},
      }),
    });
    asAdmin = await app.signIn((await holder('role-admin')).Uuid);
    asRoot = await app.signIn((await holder('root')).Uuid);
  });

  after(async () => {
    await stopUsersHttpApp();
    sinon.restore();
  });

  for (const role of ['root', 'auditor']) {
    it(`refuses an administrator taking ${role}, which it could not grant, from another account`, async () => {
      const t = await holder(role, 'helper');

      for (const next of [['helper'], ['user']]) {
        const res = await replace(asAdmin, t, next);
        expect(res.status, res.text).to.eq(403);
        expect(res.text).to.include(`may not take away ${role}`);
        expect(await globalRolesOf(t.Uuid)).to.have.members([role, 'helper']);
      }
    });
  }

  it('leaves a root holder out of reach of a ban', async () => {
    const t = await holder('root');

    await replace(asAdmin, t, ['user']);
    const banned = await asAdmin.post(`/users/security/ban/${t.Uuid}`, { reason: 'test' });

    expect(banned.status, banned.text).to.eq(403);
    expect((await User.query().where('Uuid', t.Uuid).populate('Metadata').firstOrFail()).IsBanned).to.eq(false);
  });

  it('takes away a role the caller could grant', async () => {
    const t = await holder('user', 'helper');

    const res = await replace(asAdmin, t, ['user']);

    expect(res.status, res.text).to.eq(200);
    expect(await globalRolesOf(t.Uuid)).to.deep.eq(['user']);
  });

  it('adds and removes roles in one request', async () => {
    const t = await holder('user', 'helper');

    const res = await replace(asAdmin, t, ['guest', 'helper']);

    expect(res.status, res.text).to.eq(200);
    expect(await globalRolesOf(t.Uuid)).to.have.members(['guest', 'helper']);
  });

  it('takes the same roles again, a kept root included, and changes the roles beside it', async () => {
    const t = await holder('root', 'helper');

    const same = await replace(asAdmin, t, ['root', 'helper']);
    expect(same.status, same.text).to.eq(200);
    expect(await globalRolesOf(t.Uuid)).to.have.members(['root', 'helper']);

    const beside = await replace(asAdmin, t, ['root', 'user']);
    expect(beside.status, beside.text).to.eq(200);
    expect(await globalRolesOf(t.Uuid)).to.have.members(['root', 'user']);
  });

  it('takes root away for a caller who holds it', async () => {
    const t = await holder('root');

    const res = await replace(asRoot, t, ['user']);

    expect(res.status, res.text).to.eq(200);
    expect(await globalRolesOf(t.Uuid)).to.deep.eq(['user']);
  });

  it('takes away a role no store defines any more', async () => {
    const t = await holder('retired');
    const config = DI.get(Configuration)!;
    const { retired, ...left } = config.get<RoleDefs>('authz.rbac.roles');
    config.set('authz.rbac.roles', left);

    try {
      const res = await replace(asAdmin, t, ['user']);

      expect(res.status, res.text).to.eq(200);
      expect(await globalRolesOf(t.Uuid)).to.deep.eq(['user']);
    } finally {
      config.set('authz.rbac.roles', { ...left, retired });
    }
  });
});
