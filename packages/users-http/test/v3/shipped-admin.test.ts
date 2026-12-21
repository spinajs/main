import 'mocha';
import { expect } from 'chai';
import sinon from 'sinon';

import { DefaultQueueService } from '@spinajs/queue';
import { AuthnAudit } from '@spinajs/authn';
import type { AuthnEvent } from '@spinajs/authn/contracts';
import { User } from '@spinajs/users';

import { AuthnCredentialAdminController } from '../../../authn-http/lib/v3/controllers/AuthnCredentialAdminController.js';
import { AuthnImpersonationController } from '../../../authn-http/lib/v3/controllers/AuthnImpersonationController.js';
import { Users } from '../../src/admin/controllers/Users/Users.js';
import { Security } from '../../src/admin/controllers/Users/Security.js';
import { globalRolesOf } from '../support/authz-host.js';
import { startUsersHttpApp, stopUsersHttpApp } from '../support/http-app.js';
import type { UsersHttpApp } from '../support/http-app.js';
import { REAUTH_STRATEGIES } from '../support/reauth-strategy.js';

/**
 * The shipped roles as an app gets them, unchanged: the admin acts on holders of the shipped `user` and `guest` roles.
 * The other suites use empty roles as targets, which hides what the target's own-account grants ask of the admin.
 */
describe('users-http v3: the shipped admin role manages holders of the shipped user and guest roles', function () {
  this.timeout(120000);

  let app: UsersHttpApp;
  let admin: User;
  let audited: AuthnEvent[];
  let seq = 0;

  before(async () => {
    sinon.stub(DefaultQueueService.prototype, 'emit').resolves(undefined);
    app = await startUsersHttpApp({
      controllers: [Users, Security, AuthnCredentialAdminController, AuthnImpersonationController],
      config: { 'authn.strategies': REAUTH_STRATEGIES },
    });
    admin = await app.seedUser({ login: 'shipped-admin', roles: ['admin'] });
  });

  beforeEach(() => {
    audited = [];
    sinon.stub(AuthnAudit.prototype, 'publish').callsFake(async (e: AuthnEvent) => {
      audited.push(e);
    });
  });

  afterEach(() => {
    (AuthnAudit.prototype.publish as sinon.SinonStub).restore();
  });

  after(async () => {
    await stopUsersHttpApp();
    sinon.restore();
  });

  const stored = (uuid: string) => User.query().withDeleted().where('Uuid', uuid).populate('Metadata').firstOrFail() as Promise<User>;

  for (const role of ['user', 'guest']) {
    describe(`a holder of ${role}`, () => {
      const holder = async () => {
        const t = await app.seedUser({ login: `shipped-${role}-${++seq}`, roles: [role] });
        expect(await globalRolesOf(t.Uuid)).to.deep.eq([role]);
        return t;
      };

      it('can be banned', async () => {
        const t = await holder();
        const res = await (await app.signIn(admin.Uuid)).post(`/users/security/ban/${t.Uuid}`, { reason: 'test' });
        expect(res.status, res.text).to.eq(200);
        expect((await stored(t.Uuid)).IsBanned).to.eq(true);
      });

      it('can be deactivated', async () => {
        const t = await holder();
        const res = await (await app.signIn(admin.Uuid)).post(`/users/security/deactivate/${t.Uuid}`, {});
        expect(res.status, res.text).to.eq(200);
        expect((await stored(t.Uuid)).IsActive).to.eq(false);
      });

      it('can have its e-mail changed', async () => {
        const t = await holder();
        const email = `moved-${role}-${seq}@spinajs.test`;
        const res = await (await app.signIn(admin.Uuid)).patch(`/users/${t.Uuid}`, { Email: email });
        expect(res.status, res.text).to.eq(200);
        expect((await stored(t.Uuid)).Email).to.eq(email);
      });

      it('can have its password reset', async () => {
        const t = await holder();
        const res = await (await app.signIn(admin.Uuid)).post(`/authn/admin/users/${t.Uuid}/password-reset`, { sendReset: false });
        expect(res.status, res.text).to.eq(200);
        expect(res.body).to.deep.eq({ expired: true, resetMailRequested: false });
      });

      it('can be deleted', async () => {
        const t = await holder();
        const res = await (await app.signIn(admin.Uuid)).del(`/users/${t.Uuid}`, {});
        expect(res.status, res.text).to.eq(200);
        expect((await stored(t.Uuid)).DeletedAt).to.be.ok;
      });

      it('can be impersonated', async () => {
        const t = await holder();
        // authn.impersonation.requireMfa is on by default.
        const res = await (await app.signIn(admin.Uuid, { assurance: 'aal2', mfa: ['totp'] })).post('/auth/impersonate', { target: t.Uuid });
        const refusal = audited.find((e) => e.type === 'impersonation.start' && e.outcome !== 'success');
        expect(res.status, `${res.text} ${refusal?.reason ?? ''}`).to.eq(200);
      });
    });
  }
});
