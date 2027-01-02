import 'mocha';
import { expect } from 'chai';
import { DateTime } from 'luxon';
import sinon from 'sinon';

import { DI } from '@spinajs/di';
import { FakeMfaStep, ScriptedActionHook } from '@spinajs/authn-testing';
import { DefaultQueueService } from '@spinajs/queue';
import { AddressVerificationService, MfaStep } from '@spinajs/authn/contracts';
import { User, UserAddressChange } from '@spinajs/users';

import { Users } from '../../src/admin/controllers/Users/Users.js';
import { withHook } from '../support/hooks.js';
import { startUsersHttpApp, stopUsersHttpApp } from '../support/http-app.js';
import type { Res, RoleDefs, UsersHttpApp } from '../support/http-app.js';
import { passwordCalls, resetPasswordCalls } from '../support/password-service.js';
import { ACCOUNT_PASSWORD, REAUTH_STRATEGIES } from '../support/reauth-strategy.js';

const HOUR_MS = 60 * 60 * 1000;
const REFUSED = 'not-today';

const step = new FakeMfaStep();
const EmailChangeMfaStep = () => step;

interface Mail {
  readonly to: string[];
  readonly tag: string;
}

/** `PATCH /users/:uuid` with the caller's own new Email: pending until that mailbox confirms it; another account's moves at once. */
describe('users-http v3: the email change of the own account waits for confirmation', function () {
  this.timeout(120000);

  let app: UsersHttpApp;
  let emit: sinon.SinonStub;
  let verification: AddressVerificationService;
  let seq = 0;

  before(async () => {
    emit = sinon.stub(DefaultQueueService.prototype, 'emit').resolves(undefined);
    DI.register(EmailChangeMfaStep).as(MfaStep);
    app = await startUsersHttpApp({
      controllers: [Users],
      roles: (shipped: RoleDefs): RoleDefs => ({
        ...shipped,
        member: { grants: [{ permission: 'users:update', relation: 'self' }] },
        'user-admin': { grants: ['users:read', 'users:update', 'users:credentials'] },
        plain: {},
      }),
      config: {
        'authn.strategies': [...REAUTH_STRATEGIES],
        'authn.mfa.steps': [{ name: 'fake', service: 'EmailChangeMfaStep' }],
        // The black hole sender renders nothing, and the app registers no template filesystem.
        'email.templateFs': '',
        'users.email.emailChangeRequested.enabled': true,
        'users.email.emailChanged.enabled': true,
      },
    });
    verification = await DI.resolve<AddressVerificationService>(AddressVerificationService);
  });

  after(async () => {
    await stopUsersHttpApp();
    DI.unregister(MfaStep, EmailChangeMfaStep);
    sinon.restore();
  });

  beforeEach(() => {
    emit.resetHistory();
    resetPasswordCalls();
  });

  const account = (role = 'member') => app.seedUser({ login: `pending-${++seq}`, roles: [role] });
  const stored = (uuid: string) => User.query().where('Uuid', uuid).firstOrFail();
  const pending = (u: User) => new UserAddressChange().pending({ type: 'user', id: u.Uuid });
  const called = (method: string) => passwordCalls.filter((c) => c.method === method).map((c) => c.id?.id);
  const noticesTo = (tag: string) =>
    emit.args
      .map((a) => a[0] as Partial<Mail>)
      .filter((m) => m.tag === tag)
      .map((m) => m.to);
  const patchOwn = async (u: User, body: object): Promise<Res> => (await app.signIn(u.Uuid)).patch(`/users/${u.Uuid}`, body);
  const fieldsOf = (res: Res) => ({ status: res.status, keys: Object.keys(res.body as object), headers: Object.keys(res.headers).sort() });

  it('answers EmailPending, leaves Email alone, asks for the link once and tells the current address', async () => {
    const me = await account();

    const res = await patchOwn(me, { Email: 'mine-new@spinajs.test' });

    expect(res.status, res.text).to.eq(200);
    expect(res.body).to.deep.eq({ EmailPending: 'mine-new@spinajs.test' });
    expect((await stored(me.Uuid)).Email).to.eq(me.Email);
    expect(await pending(me)).to.eq('mine-new@spinajs.test');
    expect(called('requestAddressChange')).to.deep.eq([me.Uuid]);
    expect(called('requestVerification')).to.deep.eq([]);
    expect(noticesTo('rbac-user-emailChangeRequested')).to.deep.eq([[me.Email]]);
    expect(noticesTo('rbac-user-emailChanged')).to.deep.eq([]);
  });

  it('writes a Login sent with the Email at once', async () => {
    const me = await account();

    const res = await patchOwn(me, { Email: 'both-new@spinajs.test', Login: 'both-new' });

    expect(res.status, res.text).to.eq(200);
    expect(res.body).to.deep.eq({ EmailPending: 'both-new@spinajs.test' });
    const now = await stored(me.Uuid);
    expect(now.Login).to.eq('both-new');
    expect(now.Email).to.eq(me.Email);
    expect(await pending(me)).to.eq('both-new@spinajs.test');
  });

  it('answers alike for an address another account holds, keeps nothing pending and tells the holder', async () => {
    const holder = await account();
    const free = await account();
    const taken = await account();
    const freeRes = await patchOwn(free, { Email: 'free@spinajs.test' });
    resetPasswordCalls();

    const res = await patchOwn(taken, { Email: holder.Email });

    expect(fieldsOf(res)).to.deep.eq(fieldsOf(freeRes));
    expect(res.body).to.deep.eq({ EmailPending: holder.Email });
    expect((await stored(taken.Uuid)).Email).to.eq(taken.Email);
    expect(await pending(taken)).to.eq(null);
    expect(called('requestAddressChange')).to.deep.eq([taken.Uuid]);
    expect(called('notifyAccountExists')).to.deep.eq([holder.Uuid]);
  });

  it('a taken Login answers 409 naming only Login, and asks for no link', async () => {
    const holder = await account();
    const me = await account();

    const res = await patchOwn(me, { Email: holder.Email, Login: holder.Login });

    expect(res.status, res.text).to.eq(409);
    expect(res.body).to.include({ detail: 'Login already in use' });
    expect(res.body).to.have.deep.property('parameter', [{ instancePath: '/Login', keyword: 'duplicate', params: { field: 'Login' }, message: 'Login already in use' }]);
    expect(await pending(me)).to.eq(null);
    expect(called('requestAddressChange')).to.deep.eq([]);
    expect(called('notifyAccountExists')).to.deep.eq([]);
  });

  it('a throttled request answers 429 with Retry-After and writes nothing, the Login beside it included', async () => {
    const me = await account();
    const throttle = sinon.stub(verification, 'requestAddressChange').resolves({ status: 'throttled', retryAfterSeconds: 42 });

    try {
      const res = await patchOwn(me, { Email: 'too-soon@spinajs.test', Login: 'too-soon' });

      expect(res.status, res.text).to.eq(429);
      expect(res.headers['retry-after']).to.eq('42');
      expect(res.body).to.include({ error: 'throttled' });
    } finally {
      throttle.restore();
    }
    const now = await stored(me.Uuid);
    expect(now.Login).to.eq(me.Login);
    expect(now.Email).to.eq(me.Email);
    expect(await pending(me)).to.eq(null);
    expect(noticesTo('rbac-user-emailChangeRequested')).to.deep.eq([]);
  });

  it('a refusal by a users.email.change hook answers 403 action_refused and writes nothing', async () => {
    const me = await account();
    const hook = new ScriptedActionHook();
    hook.refuse('users.email.change', REFUSED);

    const res = await withHook(hook, () => patchOwn(me, { Email: 'refused@spinajs.test', Login: 'refused' }));

    expect(res.status, res.text).to.eq(403);
    expect(res.body).to.include({ error: 'action_refused', code: REFUSED });
    const now = await stored(me.Uuid);
    expect(now.Login).to.eq(me.Login);
    expect(now.Email).to.eq(me.Email);
    expect(await pending(me)).to.eq(null);
    expect(called('requestAddressChange')).to.deep.eq([]);
  });

  it('asks for fresh authentication first', async () => {
    const me = await account();
    const client = await app.signIn(me.Uuid, { authenticatedAt: new Date(Date.now() - HOUR_MS) });

    const res = await client.patch(`/users/${me.Uuid}`, { Email: 'stale@spinajs.test' });

    expect(res.status, res.text).to.eq(403);
    expect(res.body).to.include({ error: 'fresh_auth_required' });
    expect(await pending(me)).to.eq(null);
    expect(called('requestAddressChange')).to.deep.eq([]);
  });

  describe('a caller enrolled in a second factor', () => {
    const enrolled = async (role = 'member') => {
      const u = await account(role);
      step.enrol({ type: 'user', id: u.Uuid });
      return u;
    };

    it('needs a recent one, which the password does not replace', async () => {
      const me = await enrolled();
      const body = { Email: 'enrolled@spinajs.test', Login: 'enrolled-new' };

      for (const sent of [body, { ...body, reauthPassword: ACCOUNT_PASSWORD }]) {
        const res = await patchOwn(me, sent);

        expect(res.status, res.text).to.eq(403);
        expect(res.body).to.include({ error: 'fresh_mfa_required' });
      }
      expect(await pending(me)).to.eq(null);
      expect((await stored(me.Uuid)).Login).to.eq(me.Login);
      expect(called('requestAddressChange')).to.deep.eq([]);

      const res = await (await app.signIn(me.Uuid, { assurance: 'aal2', mfa: ['fake'], mfaAt: new Date() })).patch(`/users/${me.Uuid}`, body);

      expect(res.status, res.text).to.eq(200);
      expect(res.body).to.deep.eq({ EmailPending: body.Email });
    });

    it('with an old login hears about the second factor before a wrong password', async () => {
      const me = await enrolled();
      const client = await app.signIn(me.Uuid, { authenticatedAt: new Date(Date.now() - HOUR_MS) });

      const res = await client.patch(`/users/${me.Uuid}`, { Email: 'two-stale@spinajs.test', reauthPassword: 'wrong' });

      expect(res.status, res.text).to.eq(403);
      expect(res.body).to.include({ error: 'fresh_mfa_required' });
    });

    it('an impersonation still hears impersonating', async () => {
      const me = await enrolled();
      const admin = await account('admin');
      const client = await app.signIn(me.Uuid, { impersonator: { type: 'user', id: admin.Uuid } });

      const res = await client.patch(`/users/${me.Uuid}`, { Email: 'impersonated@spinajs.test' });

      expect(res.status, res.text).to.eq(403);
      expect(res.body).to.include({ error: 'impersonating' });
    });

    it('is not asked for a new Login alone, nor for the Email of another account', async () => {
      const me = await enrolled();
      const admin = await enrolled('user-admin');
      const target = await account('plain');

      const own = await patchOwn(me, { Login: 'login-alone' });
      const other = await (await app.signIn(admin.Uuid)).patch(`/users/${target.Uuid}`, { Email: 'by-enrolled-admin@spinajs.test' });

      expect(own.status, own.text).to.eq(200);
      expect(other.status, other.text).to.eq(200);
    });
  });

  describe("an administrator's change of another account", () => {
    it('moves Email at once, unverified, and tells the old address', async () => {
      const admin = await account('user-admin');
      const target = await account('plain');
      target.EmailVerifiedAt = DateTime.now();
      await target.update();

      const res = await (await app.signIn(admin.Uuid)).patch(`/users/${target.Uuid}`, { Email: 'by-admin@spinajs.test' });

      expect(res.status, res.text).to.eq(200);
      expect(res.body).to.not.have.property('EmailPending');
      const now = await stored(target.Uuid);
      expect(now.Email).to.eq('by-admin@spinajs.test');
      expect(now.EmailVerifiedAt ?? null).to.eq(null);
      expect(await pending(target)).to.eq(null);
      expect(called('requestAddressChange')).to.deep.eq([]);
      expect(noticesTo('rbac-user-emailChanged')).to.deep.eq([[target.Email]]);
      expect(noticesTo('rbac-user-emailChangeRequested')).to.deep.eq([]);
    });

    it('still answers 409 for an address another account holds', async () => {
      const admin = await account('user-admin');
      const target = await account('plain');
      const holder = await account('plain');

      const res = await (await app.signIn(admin.Uuid)).patch(`/users/${target.Uuid}`, { Email: holder.Email });

      expect(res.status, res.text).to.eq(409);
      expect((await stored(target.Uuid)).Email).to.eq(target.Email);
    });
  });
});
