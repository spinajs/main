import 'mocha';
import { expect } from 'chai';
import sinon from 'sinon';

import { DefaultQueueService } from '@spinajs/queue';
import type { User } from '@spinajs/users';

import { Profile } from '../../src/admin/controllers/Users/Profile.js';
import { Users } from '../../src/admin/controllers/Users/Users.js';
import { startUsersHttpApp, stopUsersHttpApp } from '../support/http-app.js';
import type { HttpClient, Res, RoleDefs, UsersHttpApp } from '../support/http-app.js';

const reader = (...read: string[]) => ({ grants: [{ permission: 'users:read', fields: { read } }] });

/** `GET /users` for callers whose `users:read` grant reads only some fields: what the answer hides, the query refuses. */
describe('users-http v3: user look-ups on fields the caller may not read', function () {
  this.timeout(120000);

  let app: UsersHttpApp;
  let target: User;
  const clients: Record<string, HttpClient> = {};

  before(async () => {
    sinon.stub(DefaultQueueService.prototype, 'emit').resolves(undefined);
    app = await startUsersHttpApp({
      controllers: [Users, Profile],
      roles: (shipped: RoleDefs): RoleDefs => ({
        ...shipped,
        'login-reader': reader('Login', 'Uuid'),
        'profile-uuid-reader': reader('User.Uuid'),
        'profile-login-reader': reader('User.Login'),
        'profile-no-email-reader': reader('*', '!User.Email'),
        'no-email-reader': { grants: [{ permission: 'users:read', fields: { hide: ['Email'] } }] },
        'role-reader': reader('Login', 'Role'),
        'metadata-key-reader': reader('Login', 'Metadata.Key'),
        'metadata-reader': reader('Login', 'Metadata'),
      }),
    });

    target = await app.seedUser({ login: 'target', email: 'target@hidden.test', roles: ['user'], metadata: { 'user:niceName': 'Nice Target' } });
    for (const role of ['admin', 'login-reader', 'profile-uuid-reader', 'profile-login-reader', 'profile-no-email-reader', 'no-email-reader', 'role-reader', 'metadata-key-reader', 'metadata-reader']) {
      clients[role] = await app.signIn((await app.seedUser({ login: `the-${role}`, roles: [role] })).Uuid);
    }
  });

  after(async () => {
    await stopUsersHttpApp();
    sinon.restore();
  });

  const list = (role: string, query: { filter?: unknown; order?: unknown } = {}): Promise<Res> =>
    clients[role].get(`/users?${new URLSearchParams(Object.entries(query).map(([k, v]) => [k, JSON.stringify(v)])).toString()}`);
  const where = (Column: string, Operator: string, Value: unknown) => ({ Column, Operator, Value });
  const all = (...filters: unknown[]) => ({ op: 'and', filters });
  const logins = (res: Res) => (res.body as Array<{ Login: string }>).map((u) => u.Login);

  function refused(res: Res, column: string, what: 'filtered on' | 'sorted by'): void {
    expect(res.status, res.text).to.eq(400);
    expect(res.text).to.contain(`Column '${column}' is not answered by this list, so it cannot be ${what}`);
    expect(res.headers).to.not.have.property('x-total-count');
  }

  const HIDDEN = [
    where('Email', 'like', 'target@'),
    where('CreatedAt', 'gt', '2020-01-01T00:00:00.000Z'),
    where('LastLoginAt', 'isnull', null),
    where('DeletedAt', 'notnull', null),
    where('IsActive', 'eq', true),
    where('Role', 'eq', 'user'),
    where('user:niceName', 'like', 'Nice'),
  ];

  for (const condition of HIDDEN) {
    it(`refuses a filter on ${condition.Column} with 400`, async () => {
      refused(await list('login-reader', { filter: all(condition) }), condition.Column, 'filtered on');
    });
  }

  it('refuses a hidden column inside a nested filter group', async () => {
    const filter = all(where('Login', 'eq', 'target'), { op: 'or', filters: [where('Login', 'eq', 'target'), where('Email', 'like', 'target@')] });

    refused(await list('login-reader', { filter }), 'Email', 'filtered on');
  });

  it('refuses a sort by a hidden column with 400', async () => {
    refused(await list('login-reader', { order: { column: 'Email', order: 'ASC' } }), 'Email', 'sorted by');
  });

  for (const order of [{ column: 'CreatedAt', order: 'ASC' }, { order: 'ASC' }]) {
    it(`sorts by the default column for a caller who may not read it: ${JSON.stringify(order)}`, async () => {
      const res = await list('login-reader', { order });

      expect(res.status, res.text).to.eq(200);
      expect(logins(res)).to.include('target');
    });
  }

  it('answers a plain list, although its default sort column is hidden', async () => {
    const res = await list('login-reader');

    expect(res.status, res.text).to.eq(200);
    expect(logins(res)).to.include('target');
    for (const row of res.body as object[]) {
      expect(Object.keys(row)).to.have.members(['Uuid', 'Login']);
    }
  });

  it('filters and sorts by the columns the caller may read', async () => {
    const res = await list('login-reader', { filter: all(where('Uuid', 'eq', target.Uuid), where('Login', 'like', 'targ')), order: { column: 'Login', order: 'ASC' } });

    expect(res.status, res.text).to.eq(200);
    expect(logins(res)).to.deep.eq(['target']);
  });

  it('filters by Role for a grant that names the field', async () => {
    const res = await list('role-reader', { filter: all(where('Role', 'eq', 'user')) });

    expect(res.status, res.text).to.eq(200);
    expect(logins(res)).to.deep.eq(['target']);
  });

  it('filters by user:niceName only for a grant that reads metadata values', async () => {
    const filter = all(where('user:niceName', 'eq', 'Nice Target'));
    refused(await list('metadata-key-reader', { filter }), 'user:niceName', 'filtered on');

    const res = await list('metadata-reader', { filter });
    expect(res.status, res.text).to.eq(200);
    expect(logins(res)).to.deep.eq(['target']);
  });

  it('filters and sorts by every column for a grant without a field limit', async () => {
    for (const condition of HIDDEN) {
      const res = await list('admin', { filter: all(condition), order: { column: 'Email', order: 'ASC' } });
      expect(res.status, `${condition.Column}: ${res.text}`).to.eq(200);
    }
  });

  describe('GET /users/profile/:login', () => {
    const profile = (role: string, value: string) => clients[role].get(`/users/profile/${encodeURIComponent(value)}`);

    /** Differ between any two requests. */
    const VARYING = ['date', 'server-timing', 'traceparent', 'x-request-id', 'x-response-time'];
    const seen = ({ status, text, headers }: Res) => ({ status, text, headers: Object.entries(headers).filter(([name]) => !VARYING.includes(name)) });

    const PROFILE_BY = [
      { role: 'admin', login: 200, email: 200, uuid: 200 },
      { role: 'profile-uuid-reader', login: 404, email: 404, uuid: 200 },
      { role: 'profile-login-reader', login: 200, email: 404, uuid: 200 },
      { role: 'profile-no-email-reader', login: 200, email: 404, uuid: 200 },
      { role: 'no-email-reader', login: 200, email: 404, uuid: 200 },
    ];
    for (const { role, ...want } of PROFILE_BY) {
      it(`finds a profile for ${role} only by a uuid or a field it may read`, async () => {
        const missing = await profile(role, 'nobody');
        expect(missing.status, missing.text).to.eq(404);
        const got = { login: await profile(role, 'target'), email: await profile(role, 'target@hidden.test'), uuid: await profile(role, target.Uuid) };

        for (const [by, status] of Object.entries(want)) {
          const res = got[by as keyof typeof got];
          expect(res.status, `${by}: ${res.text}`).to.eq(status);
          if (status === 404) expect(seen(res), by).to.deep.eq(seen(missing));
        }
      });
    }
  });
});
