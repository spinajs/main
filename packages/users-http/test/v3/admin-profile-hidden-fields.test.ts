import 'mocha';
import { expect } from 'chai';
import sinon from 'sinon';

import { Injectable } from '@spinajs/di';
import { DefaultQueueService } from '@spinajs/queue';
import { UserProfile, UserProfileProvider } from '@spinajs/users';
import type { User } from '@spinajs/users';

import { Profile } from '../../src/admin/controllers/Users/Profile.js';
import { Users } from '../../src/admin/controllers/Users/Users.js';
import { startUsersHttpApp, stopUsersHttpApp } from '../support/http-app.js';
import type { HttpClient, RoleDefs, UsersHttpApp } from '../support/http-app.js';

const reader = (...read: string[]) => ({ grants: [{ permission: 'users:read', fields: { read } }] });

const ROLES: RoleDefs = {
  'no-email': { grants: [{ permission: 'users:read', fields: { hide: ['Email'] } }] },
  // The role of docs/users-http/recipes/03-protect-admin-routes-and-limit-fields.md.
  support: reader('Uuid', 'Login', 'IsActive', 'CreatedAt', 'LastLoginAt', 'DeletedAt'),
  'plain-names': reader('Login', 'Email', 'User.Uuid'),
  'nested-login': reader('User.Login'),
  'nested-email': reader('Uuid', 'User.Email'),
  'nested-no-email': reader('*', '!User.Email'),
};

@Injectable(UserProfileProvider)
class ContactProfileProvider extends UserProfileProvider {
  public async retrieve<T>(user: string | number | User): Promise<UserProfile<T>> {
    return new UserProfile<T>(user as User, { Email: 'orders@shop.test' } as T);
  }
}

/** `GET /users/profile/:login` holds the user under `User`; a field a grant hides on the other `/users` routes is hidden there too. */
describe('users-http v3: fields of the admin profile the caller may not read', function () {
  this.timeout(120000);

  let app: UsersHttpApp;
  let target: User;
  const clients: Record<string, HttpClient> = {};

  before(async () => {
    sinon.stub(DefaultQueueService.prototype, 'emit').resolves(undefined);
    app = await startUsersHttpApp({
      controllers: [Users, Profile],
      roles: (shipped: RoleDefs): RoleDefs => ({ ...shipped, ...ROLES }),
      config: { 'users.user.profile': ContactProfileProvider.name },
    });

    target = await app.seedUser({ login: 'target', email: 'target@hidden.test' });
    for (const role of ['admin', ...Object.keys(ROLES)]) {
      clients[role] = await app.signIn((await app.seedUser({ login: `the-${role}`, roles: [role] })).Uuid);
    }
  });

  after(async () => {
    await stopUsersHttpApp();
    sinon.restore();
  });

  const profile = async (role: string) => {
    const res = await clients[role].get(`/users/profile/${target.Uuid}`);
    expect(res.status, res.text).to.eq(200);
    return res.body as { User: object; AdditionalData?: object };
  };

  it('answers no email to a role that hides Email, as GET /users/:uuid does', async () => {
    const single = await clients['no-email'].get(`/users/${target.Uuid}`);
    expect(single.body).to.include({ Login: 'target' }).and.not.have.property('Email');

    const { User: answered } = await profile('no-email');
    expect(answered).to.include({ Uuid: target.Uuid, Login: 'target' }).and.not.have.property('Email');
  });

  it('answers every field to a grant without a field set', async () => {
    expect((await profile('admin')).User).to.include({ Uuid: target.Uuid, Login: 'target', Email: 'target@hidden.test' });
  });

  it('keeps the meaning of a grant that names a field under User', async () => {
    expect(await profile('nested-email')).to.deep.eq({ User: { Email: 'target@hidden.test' } });

    const hidden = (await profile('nested-no-email')).User;
    expect(hidden).to.include({ Login: 'target' }).and.not.have.property('Email');
  });

  it('shows no field a grant lists by its plain name only', async () => {
    expect(await profile('plain-names')).to.deep.eq({ User: { Uuid: target.Uuid } });
  });

  it('leaves AdditionalData to the names the grant gives for it', async () => {
    expect((await profile('no-email')).AdditionalData).to.deep.eq({ Email: 'orders@shop.test' });
  });

  const lookUp = (role: string, value: string) => clients[role].get(`/users/profile/${encodeURIComponent(value)}`);

  const LOOK_UPS = [
    { role: 'admin', login: 200, email: 200 },
    { role: 'no-email', login: 200, email: 404 },
    { role: 'nested-login', login: 200, email: 404 },
    { role: 'nested-no-email', login: 200, email: 404 },
    { role: 'support', login: 404, email: 404 },
  ];
  for (const { role, ...want } of LOOK_UPS) {
    it(`finds a profile for ${role} only by a field it reads, else answers as for a missing user`, async () => {
      const missing = await lookUp(role, 'nobody');
      expect(missing.status, missing.text).to.eq(404);

      const got = { login: await lookUp(role, 'target'), email: await lookUp(role, 'target@hidden.test') };
      for (const by of ['login', 'email'] as const) {
        expect(got[by].status, `${by}: ${got[by].text}`).to.eq(want[by]);
        if (want[by] === 404) expect(got[by].text, by).to.eq(missing.text);
      }
    });
  }
});
