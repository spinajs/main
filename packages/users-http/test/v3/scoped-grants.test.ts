import 'mocha';
import { expect } from 'chai';
import sinon from 'sinon';

import { DI } from '@spinajs/di';
import { DefaultQueueService } from '@spinajs/queue';
import { SYSTEM } from '@spinajs/authz';
import type { Principal, ResourceRef } from '@spinajs/authz';
import { PrincipalSource } from '@spinajs/authz-http';
import type { Request } from '@spinajs/http';
import { User, UserMetadataBase } from '@spinajs/users';

import { Users } from '../../src/admin/controllers/Users/Users.js';
import { Security } from '../../src/admin/controllers/Users/Security.js';
import { Profile } from '../../src/admin/controllers/Users/Profile.js';
import { UserMetadataController } from '../../src/controllers/UserMetadataController.js';
import { rootAdmin } from '../support/authz-host.js';
import { startUsersHttpApp, stopUsersHttpApp } from '../support/http-app.js';
import type { HttpClient, Res, RoleDefs, UsersHttpApp } from '../support/http-app.js';

const ORG_7: ResourceRef = { type: 'org', id: 'org-7' };
const CEILING = 'x-test-ceiling-org';

/** The session principal limited to the org named in `x-test-ceiling-org`, as a token scoped to one org is. */
class CeilingSource extends PrincipalSource {
  public readonly name = 'users-http-test-ceiling';
  // Before authn-http's AuthnPrincipalSource (50), which answers with the bare session principal.
  public readonly order = 40;

  public async authenticate(req: Request): Promise<Principal | null> {
    const org = req.headers[CEILING];
    const session = req.storage?.AuthnPrincipal;
    if (typeof org !== 'string' || !session) return null;
    const limited: Principal = { ...session, ceiling: { resources: [{ type: 'org', id: org }] } };
    return limited;
  }
}

type Method = 'GET' | 'POST' | 'PATCH' | 'DELETE';
type Route = [string, Method, string, unknown?];

const OPERATOR = ['users:*', 'user:read', 'user:update', 'user.metadata:*', 'user:impersonate', 'authz:assignments.manage'];

/**
 * Next to the conditional grants of admin-access.test.ts: a role assigned in one org, a token limited to one org, and a
 * $global role barred in one org. Users have no org parent, so the first two reach no other user.
 */
describe('users-http v3: grants held in one scope', function () {
  this.timeout(120000);

  let app: UsersHttpApp;
  let seq = 0;
  const users: Record<string, User> = {};

  const grantAt = async (uuid: string, role: string, scope: ResourceRef) => {
    const [r] = await (await rootAdmin()).execute(SYSTEM, [{ kind: 'assignment.grant', subject: { type: 'user', id: uuid }, role, scope }], { reason: 'test seed' });
    expect(r.ok, JSON.stringify(r)).to.eq(true);
  };
  const seed = (login: string, roles: string[] = []) => app.seedUser({ login, roles, metadata: { 'user:niceName': `nice-${login}` } });
  const target = () => seed(`target-${++seq}`, ['member']);
  const niceRow = (user: User) => UserMetadataBase.where({ user_id: user.Id, Key: 'user:niceName' }).firstOrFail();
  const stored = (uuid: string) => User.query().withDeleted().where('Uuid', uuid).firstOrFail();

  before(async () => {
    sinon.stub(DefaultQueueService.prototype, 'emit').resolves(undefined);
    DI.register(CeilingSource).as(PrincipalSource);
    app = await startUsersHttpApp({
      controllers: [Users, Security, Profile, UserMetadataController],
      // The org assignments are AuthzAdmin commands checked at org:org-7.
      permissions: { 'authz:assignments.manage': { types: ['authz', 'org'] } },
      roles: (shipped: RoleDefs): RoleDefs => ({ ...shipped, member: {}, operator: { grants: OPERATOR }, barred: { deny: true, grants: OPERATOR } }),
    });

    users.chief = await seed('chief', ['operator']);
    users.token = await seed('token', ['operator']);
    users.regional = await seed('regional');
    await grantAt(users.regional.Uuid, 'operator', ORG_7);
    users.limited = await seed('limited', ['operator']);
    await grantAt(users.limited.Uuid, 'barred', ORG_7);
  });

  after(async () => {
    await stopUsersHttpApp();
    DI.unregister(CeilingSource);
    sinon.restore();
  });

  /** Every admin and metadata route at target `t`; `gone` is soft-deleted, `t2` takes the role change. */
  const routes = async (t: User, me: User): Promise<Route[]> => {
    const gone = await target();
    await (await User.query().where('Uuid', gone.Uuid).firstOrFail()).destroy();
    const t2 = await target();
    return [
      ['list', 'GET', '/users'],
      ['get', 'GET', `/users/${t.Uuid}`],
      ['byLogin', 'GET', `/users/byLogin/${t.Login}`],
      ['profile', 'GET', `/users/profile/${t.Login}`],
      ['create', 'POST', '/users', { Login: `new-${++seq}`, Email: `new-${seq}@spinajs.test`, Role: 'member' }],
      ['patch', 'PATCH', `/users/${t.Uuid}`, { Login: `renamed-${++seq}` }],
      ['roles of another', 'PATCH', `/users/${t2.Uuid}`, { Role: ['member', 'operator'] }],
      ['restore', 'PATCH', `/users/${gone.Uuid}/restore`],
      ['sessions', 'GET', `/users/security/sessions/${t.Uuid}`],
      ['meta.list', 'GET', `/user/${t.Uuid}/metadata`],
      ['meta.get', 'GET', `/user/${t.Uuid}/metadata/user:niceName`],
      ['meta.add', 'POST', `/user/${t.Uuid}/metadata`, { Key: 'user:probe', Value: 'x', Type: 'string' }],
      ['meta.patch', 'PATCH', `/user/${t.Uuid}/metadata/user:niceName`, { Key: 'user:niceName', Value: 'changed', Type: 'string' }],
      ['meta.delete', 'DELETE', `/user/${t.Uuid}/metadata/${(await niceRow(t)).Id}`],
      ['own.add', 'POST', '/user/metadata', { Key: 'user:own', Value: 'x', Type: 'string' }],
      ['own.patch', 'PATCH', '/user/metadata/user:niceName', { Key: 'user:niceName', Value: 'own-changed', Type: 'string' }],
      ['own.delete', 'DELETE', `/user/metadata/${(await niceRow(me)).Id}`],
      ['ban', 'POST', `/users/security/ban/${t.Uuid}`, { reason: 'test' }],
      ['unban', 'POST', `/users/security/unban/${t.Uuid}`],
      ['deactivate', 'POST', `/users/security/deactivate/${t.Uuid}`],
      ['activate', 'POST', `/users/security/activate/${t.Uuid}`],
      ['delete', 'DELETE', `/users/${t.Uuid}`],
    ];
  };

  const statuses = async (client: HttpClient, list: Route[], headers: Record<string, string> = {}) => {
    const out: Record<string, number> = {};
    for (const [name, method, path, body] of list) out[name] = (await client.send(method, path, body, headers)).status;
    return out;
  };

  async function untouched(t: User): Promise<void> {
    const now = await stored(t.Uuid);
    expect({ Login: now.Login, deleted: !!now.DeletedAt, IsActive: now.IsActive, IsBanned: now.IsBanned }).to.deep.eq({ Login: t.Login, deleted: false, IsActive: true, IsBanned: false });
    expect((await niceRow(t)).Value).to.eq(`nice-${t.Login}`);
  }

  it('a role held at $global reaches every route', async () => {
    const t = await target();
    const answers = await statuses(await app.signIn(users.chief.Uuid), await routes(t, users.chief));
    expect(Object.entries(answers).filter(([, s]) => s !== 200)).to.deep.eq([]);
  });

  for (const [who, login, headers] of [
    ['a role held in org 7', 'regional', {}],
    ['a $global role in a token limited to org 7', 'token', { [CEILING]: 'org-7' }],
  ] as const) {
    it(`${who} reaches no other user, and none of its own metadata entries`, async () => {
      const me = users[login];
      const t = await target();
      const client = await app.signIn(me.Uuid);

      const answers = await statuses(client, await routes(t, me), headers);
      expect(Object.entries(answers).filter(([, s]) => s !== 403)).to.deep.eq([]);
      await untouched(t);

      const own: Res = await client.get('/user/metadata', headers);
      expect(own.status).to.eq(200);
      expect(own.body).to.deep.eq([]);
      expect((await client.get('/users/roles', headers)).body).to.deep.eq([]);
    });
  }

  it('a $global role barred in org 7 reaches a user outside org 7 on the row routes, and is refused what needs every user', async () => {
    const t = await target();
    const answers = await statuses(await app.signIn(users.limited.Uuid), await routes(t, users.limited));
    const reached = Object.entries(answers).filter(([, s]) => s !== 403).map(([name]) => name);

    // Its residual on the type, `not under org:org-7`, is not `true`: the routes that cannot decide on one row refuse it.
    expect(reached).to.have.members(['get', 'byLogin', 'profile', 'patch', 'roles of another', 'sessions', 'own.add', 'own.patch', 'own.delete', 'delete']);
  });
});
