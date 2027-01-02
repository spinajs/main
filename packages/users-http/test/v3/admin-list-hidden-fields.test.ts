import 'mocha';
import { expect } from 'chai';
import sinon from 'sinon';

import { DefaultQueueService } from '@spinajs/queue';
import type { User } from '@spinajs/users';

import { Users } from '../../src/admin/controllers/Users/Users.js';
import { startUsersHttpApp, stopUsersHttpApp } from '../support/http-app.js';
import type { HttpClient, Res, RoleDefs, UsersHttpApp } from '../support/http-app.js';

const reader = (...read: string[]) => ({ grants: [{ permission: 'users:read', fields: { read } }] });

/** `GET /users` for callers whose `users:read` grant reads only some fields: what the answer hides, the query refuses. */
describe('users-http v3: filter and sort of the user list on fields the caller may not read', function () {
  this.timeout(120000);

  let app: UsersHttpApp;
  let target: User;
  const clients: Record<string, HttpClient> = {};

  before(async () => {
    sinon.stub(DefaultQueueService.prototype, 'emit').resolves(undefined);
    app = await startUsersHttpApp({
      controllers: [Users],
      roles: (shipped: RoleDefs): RoleDefs => ({
        ...shipped,
        'login-reader': reader('Login', 'Uuid'),
        'role-reader': reader('Login', 'Role'),
        'metadata-key-reader': reader('Login', 'Metadata.Key'),
        'metadata-reader': reader('Login', 'Metadata'),
      }),
    });

    target = await app.seedUser({ login: 'target', email: 'target@hidden.test', roles: ['user'], metadata: { 'user:niceName': 'Nice Target' } });
    for (const role of ['admin', 'login-reader', 'role-reader', 'metadata-key-reader', 'metadata-reader']) {
      clients[role] = await app.signIn((await app.seedUser({ login: `the-${role}`, roles: [role] })).Uuid);
    }
  });

  after(async () => {
    await stopUsersHttpApp();
    sinon.restore();
  });

  const list = (role: string, query: { filter?: unknown; order?: unknown; pagination?: unknown } = {}): Promise<Res> =>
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

  it('answers a page with its total, Content-Range and the Link to the other pages', async () => {
    const order = { column: 'Login', order: 'ASC' };
    const filter = all(where('Login', 'like', '-reader'));

    const res = await list('admin', { filter, order, pagination: { limit: 2, page: 1 } });

    expect(res.status, res.text).to.eq(200);
    expect(logins(res)).to.deep.eq(['the-metadata-reader', 'the-role-reader']);
    expect(res.headers).to.include({ 'x-total-count': '4', 'content-range': 'items 2-3/4' });

    const links = [...res.headers.link.matchAll(/<([^>]+)>; rel="(\w+)"/g)].map(([, target, rel]) => ({ rel, target }));
    expect(links.map((l) => l.rel)).to.deep.eq(['first', 'prev', 'last']);

    const first = new URL(links[0].target, 'http://app.test').searchParams;
    expect(JSON.parse(first.get('pagination')!)).to.deep.eq({ limit: 2, page: 0 });
    expect(JSON.parse(first.get('filter')!)).to.deep.eq(filter);
    expect(logins(await clients.admin.get(links[0].target))).to.deep.eq(['the-login-reader', 'the-metadata-key-reader']);
  });

  it('links the next page with the page size the list applied', async () => {
    const res = await list('admin', { pagination: { limit: 2, page: 1 } });

    expect(res.status, res.text).to.eq(200);
    expect(res.headers['content-range']).to.eq(`items 2-3/${res.headers['x-total-count']}`);
    const next = /<([^>]+)>; rel="next"/.exec(res.headers.link)![1];
    expect(JSON.parse(new URL(next, 'http://app.test').searchParams.get('pagination')!)).to.deep.eq({ limit: 2, page: 2 });
  });

  it('filters and sorts by every column for a grant without a field limit', async () => {
    for (const condition of HIDDEN) {
      const res = await list('admin', { filter: all(condition), order: { column: 'Email', order: 'ASC' } });
      expect(res.status, `${condition.Column}: ${res.text}`).to.eq(200);
    }
  });
});
