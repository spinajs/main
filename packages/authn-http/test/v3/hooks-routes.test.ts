import 'mocha';
import { expect } from 'chai';
import sinon from 'sinon';
import type { IContainer } from '@spinajs/di';
import { ActionHook, ActionRefused } from '@spinajs/hooks';
import { CredentialAdminRule } from '@spinajs/authn/hooks';
import type { CredentialAdminVerdict } from '@spinajs/authn/hooks';
import { AuthenticationStrategy, AuthnEventListener, AuthnThrottle, IdentityStore, KeyRegistry, MfaEnrolmentService, PasskeyService, PasswordService, PrincipalFactory, RoleSource, SessionIssuer, TokenService } from '@spinajs/authn/contracts';
import type { AuthnContext, AuthnFacts, IdentityRef, Principal, Session, SessionHandle } from '@spinajs/authn/contracts';
import { FakeIdentityStore, FakeRoleSource, FakeStrategy, MemorySessionIssuer, RecordingEventListener, RecordingPrincipalFactory, RecordingThrottle, ScriptedActionHook, generateKeyPair } from '@spinajs/authn-testing';

import { AuthnActiveRoleController } from '../../src/v3/controllers/AuthnActiveRoleController.js';
import { AuthnCodeLoginController } from '../../src/v3/controllers/AuthnCodeLoginController.js';
import { AuthnCredentialAdminController } from '../../src/v3/controllers/AuthnCredentialAdminController.js';
import { AuthnKeysController } from '../../src/v3/controllers/AuthnKeysController.js';
import { AuthnLoginController } from '../../src/v3/controllers/AuthnLoginController.js';
import { AuthnMfaEnrolmentController } from '../../src/v3/controllers/AuthnMfaEnrolmentController.js';
import { AuthnPasskeyController } from '../../src/v3/controllers/AuthnPasskeyController.js';
import { AuthnPasswordController } from '../../src/v3/controllers/AuthnPasswordController.js';
import { AuthnSessionsController } from '../../src/v3/controllers/AuthnSessionsController.js';
import { AuthnTokensController } from '../../src/v3/controllers/AuthnTokensController.js';
import { AuthnProbeController } from '../support/AuthnProbeController.js';
import { AUTHN_PROBE_PATH } from './probe.js';
import { bind, startHttpApp } from './app.js';
import type { HttpAnswer, HttpApp } from './app.js';

const CODE = 'not-today';
const IP = '192.0.2.7';
const TARGET: IdentityRef = { type: 'user', id: '0a1b2c3d-0000-4000-8000-000000000001' };

/** Like the users ORM model a principal may carry: a method of its own and a cycle, so structuredClone refuses it. */
class LiveModel {
  public readonly self: LiveModel = this;
  public readonly reload = (): void => undefined;
}

/** Keeps the principals it gave out, as the routes and the middleware got them. */
class LivePrincipals extends RecordingPrincipalFactory {
  public readonly made: Principal[] = [];

  constructor() {
    super({ derive: () => ({ tier: 'basic' }) });
  }

  public async principalOf(...args: Parameters<PrincipalFactory['principalOf']>): Promise<Principal> {
    const principal = { ...(await super.principalOf(...args)), identity: new LiveModel() };
    this.made.push(principal);
    return principal;
  }
}

/** What a careless hook writes in place, and where in the value it is shown. */
type Write = readonly [target: (shown: Record<string, unknown>) => unknown, patch: object];

const principalWrites = (principal: Write[0]): Write[] => [
  [(shown) => (principal(shown) as Principal).ceiling?.roles, { 1: 'admin' }],
  [(shown) => (principal(shown) as Principal).attributes, { tier: 'gold' }],
  [principal, { id: 'someone-else' }],
  [principal, { ceiling: undefined }],
];

const facts = (): AuthnFacts => ({ method: 'password', strategy: 'local', assurance: 'aal1', mfa: [], authenticatedAt: new Date() });

describe('action hooks on the authn routes', function () {
  this.timeout(30000);

  const hook = new ScriptedActionHook();
  const sessions = new MemorySessionIssuer();
  const events = new RecordingEventListener();
  const identities = new FakeIdentityStore();
  const principals = new LivePrincipals();
  const roles = new FakeRoleSource();
  const alice = identities.add({ login: 'alice' });
  // The part of each service that the routes of this suite call.
  const passwords = { change: sinon.stub(), requestCode: sinon.stub<[string, AuthnContext], Promise<unknown>>() };
  const passkeys = { register: sinon.stub(), remove: sinon.stub() };
  const tokens = { create: sinon.stub(), revoke: sinon.stub() };
  const keys = { register: sinon.stub() };
  const mfa = { enabled: () => true, begin: sinon.stub(), adminReset: sinon.stub() };
  /** What the rule answers, and the admins it was asked about. */
  const rule = { verdict: (): unknown => ({ ok: true }), asked: [] as Principal[] };
  class SuiteRule extends CredentialAdminRule {
    public async allowed(actor: Principal): Promise<CredentialAdminVerdict> {
      rule.asked.push(actor);
      return rule.verdict() as CredentialAdminVerdict;
    }
  }

  let app: HttpApp;
  let session: SessionHandle;
  let tried: number;

  /** A request of alice's browser, or with `cookie` false of a client without a session. */
  const send = (method: string, path: string, body?: unknown, cookie = true): Promise<HttpAnswer> =>
    app.send(path, { method, headers: { Origin: app.origin, 'X-Forwarded-For': IP, ...(cookie ? { Cookie: app.cookie(session.id) } : {}) }, body });

  const live = async (handle = session): Promise<boolean> => (await sessions.restore(handle.id)) !== null;
  const audited = () => events.all().map((e) => [e.type, e.outcome, e.reason]);

  function expectRefused(res: HttpAnswer, status = 403, code = CODE): void {
    expect(res.status, res.text).to.eq(status);
    expect(res.body).to.deep.include({ error: 'action_refused', code });
  }

  function tamper(action: string, writes: readonly Write[], phase?: 'before' | 'after'): void {
    for (const [target, patch] of writes) {
      hook.tamper(
        action,
        (shown) => {
          const value = target(shown);
          // The hook swallows a TypeError as a refused write; a target that is not there must not pass for one.
          if (typeof value !== 'object' || value === null) return;
          tried++;
          Object.assign(value, patch);
        },
        phase,
      );
    }
  }

  function expectNoWriteLanded(writes: number): void {
    expect(tried).to.eq(writes);
    expect(hook.landed()).to.deep.eq([]);
  }

  before(async () => {
    app = await startHttpApp({
      controllers: [AuthnActiveRoleController, AuthnCodeLoginController, AuthnCredentialAdminController, AuthnKeysController, AuthnLoginController, AuthnMfaEnrolmentController, AuthnPasskeyController, AuthnPasswordController, AuthnSessionsController, AuthnTokensController, AuthnProbeController],
      authn: {
        strategies: [{ name: 'passkey', service: 'HooksSuitePasskeys' }],
        throttle: { service: 'HooksSuiteThrottle' },
        keys: { challenge: { audience: 'https://api.example.test' } },
      },
      http: { trustProxy: 1 },
      register: (c: IContainer) => {
        c.register(SuiteRule).as(ActionHook);
        bind(c, ActionHook, 'HooksSuiteHook', hook);
        bind(c, AuthenticationStrategy, 'HooksSuitePasskeys', new FakeStrategy({ name: 'passkey', kinds: ['webauthn'], interactive: true, keys: () => [], verify: () => ({ ok: false, reason: 'invalid_credentials' }) }));
        bind(c, AuthnEventListener, 'HooksSuiteEvents', events);
        bind(c, AuthnThrottle, 'HooksSuiteThrottle', new RecordingThrottle());
        bind(c, IdentityStore, 'HooksSuiteIdentities', identities);
        bind(c, KeyRegistry, 'HooksSuiteKeys', keys);
        bind(c, MfaEnrolmentService, 'HooksSuiteMfa', mfa);
        bind(c, PasskeyService, 'HooksSuitePasskeyService', passkeys);
        bind(c, PasswordService, 'HooksSuitePasswords', passwords);
        bind(c, PrincipalFactory, 'HooksSuitePrincipals', principals);
        bind(c, RoleSource, 'HooksSuiteRoles', roles);
        bind(c, SessionIssuer, 'HooksSuiteSessions', sessions);
        bind(c, TokenService, 'HooksSuiteTokens', tokens);
      },
    });
    await roles.grant(alice, [{ role: 'viewer', requirePassword: false }]);
  });

  beforeEach(async () => {
    session = await sessions.issue(alice, facts());
    tried = 0;
  });

  afterEach(async () => {
    await sessions.revokeAll(alice);
    hook.reset();
    events.clear();
    principals.made.length = 0;
    rule.verdict = () => ({ ok: true });
    rule.asked.length = 0;
    for (const service of [passwords, passkeys, tokens, keys, mfa]) for (const method of Object.values(service)) if ('reset' in method) method.reset();
  });

  after(() => app?.dispose());

  describe('POST /auth/logout', () => {
    it('refused answers 403 { code }, the session still restores and no Clear-Site-Data or cleared cookie is sent', async () => {
      hook.refuse('authn.logout', CODE);
      const res = await send('POST', '/auth/logout');
      expectRefused(res);
      expect(res.headers).to.not.have.any.keys('clear-site-data', 'set-cookie');
      expect(await live()).to.eq(true);
      expect(audited()).to.deep.eq([['logout', 'failure', `hook:${CODE}`]]);
    });

    it('a hook writing the session handle in place still ends the session of the cookie', async () => {
      tamper('authn.logout', [[(i) => (i.session as Session).handle, { id: 'forged' }]]);
      expect((await send('POST', '/auth/logout')).status).to.eq(200);
      expect(await live()).to.eq(false);
      expectNoWriteLanded(1);
    });

    it('without a refusal the session ends and the hook sees it once before and once after', async () => {
      expect((await send('POST', '/auth/logout')).status).to.eq(200);
      expect(await live()).to.eq(false);
      expect(hook.calls('authn.logout').map((c) => c.phase)).to.deep.eq(['before', 'after']);
    });
  });

  describe('session management', () => {
    let other: SessionHandle;

    beforeEach(async () => {
      other = await sessions.issue(alice, facts());
    });

    it('DELETE /user/sessions/:handle refused answers 403 and the session is kept', async () => {
      const handle = (await sessions.restore(other.id))!.facts.sessionHandle!;
      hook.refuse('authn.sessions.revoke', CODE);
      expectRefused(await send('DELETE', `/user/sessions/${handle}`));
      expect(await live(other)).to.eq(true);
      expect(hook.calls('authn.sessions.revoke')[0].input.handle).to.eq(handle);
    });

    it('DELETE /user/sessions refused answers 403 and every session is kept', async () => {
      hook.refuse('authn.sessions.revoke', CODE);
      expectRefused(await send('DELETE', '/user/sessions'));
      expect([await live(), await live(other)]).to.deep.eq([true, true]);
      expect(hook.calls('authn.sessions.revoke')[0].input.handle).to.eq('others');
    });

    it('a hook writing ctx.session in place does not move which session DELETE /user/sessions keeps', async () => {
      tamper('authn.sessions.revoke', [[(i) => (i.ctx as AuthnContext).session, { id: other.id }]]);
      expect((await send('DELETE', '/user/sessions')).body).to.deep.eq({ Revoked: 1 });
      expect([await live(), await live(other)]).to.deep.eq([true, false]);
      expectNoWriteLanded(1);
    });
  });

  describe('POST /auth/active-role', () => {
    it('refused answers 403, the role and the session id are unchanged, and it is audited as role.switch', async () => {
      hook.refuse('authn.role.switch', CODE);
      const res = await send('POST', '/auth/active-role', { role: 'viewer' });
      expectRefused(res);
      expect(res.headers).to.not.have.property('set-cookie');
      const now = await sessions.restore(session.id);
      expect(now, 'the id did not rotate').to.not.eq(null);
      expect(now!.activeRole).to.eq(undefined);
      expect(audited()).to.deep.eq([['role.switch', 'failure', `hook:${CODE}`]]);
      expect(events.all()[0].identity).to.deep.eq(alice);
    });

    it('a hook writing the session handle in place, or the principal it is shown after, moves neither the rotation nor the answer', async () => {
      tamper('authn.role.switch', [[(i) => (i.session as Session).handle, { id: 'forged' }]]);
      tamper('authn.role.switch', principalWrites((output) => output), 'after');
      const res = await send('POST', '/auth/active-role', { role: 'viewer' });
      expect(res.status, res.text).to.eq(200);
      expect(res.body).to.deep.include({ Identity: alice, ActiveRole: 'viewer' });
      expect(await live(), 'the real session rotated').to.eq(false);
      expect(principals.made.at(-1)).to.deep.include({ id: alice.id, ceiling: { roles: ['viewer'] }, attributes: { tier: 'basic' } });
      expectNoWriteLanded(5);
    });
  });

  describe('credential admin', () => {
    const endSessions = () => send('DELETE', `/authn/admin/users/${TARGET.id}/sessions`);
    let held: SessionHandle;

    beforeEach(async () => {
      held = await sessions.issue(TARGET, facts());
    });

    afterEach(() => sessions.revokeAll(TARGET));

    it('refused answers 403 after the rule allowed, and nothing is revoked', async () => {
      hook.refuse('authn.admin.credentials', CODE);
      expectRefused(await endSessions());
      expect(rule.asked).to.have.length(1);
      expect(await live(held)).to.eq(true);
      expect(hook.calls('authn.admin.credentials')[0].input).to.deep.include({ action: 'sessions', target: TARGET });
      expect(audited()).to.deep.eq([['session.revoke', 'failure', `hook:${CODE}`]]);
    });

    it('a hook writing the target or the actor in place does not move the effect', async () => {
      tamper('authn.admin.credentials', [
        [(i) => i.target, { id: alice.id }],
        [(i) => i.actor, { id: 'someone-else' }],
      ]);
      const res = await endSessions();
      expect(res.status, res.text).to.eq(200);
      expect(res.body).to.deep.eq({ revoked: 1 });
      expect([await live(held), await live()]).to.deep.eq([false, true]);
      expect(events.all()[0]).to.deep.include({ identity: TARGET, actor: alice });
      expectNoWriteLanded(2);
    });

    it("the rule judges the admin's whole principal, its authn facts included", async () => {
      await endSessions();
      const [actor] = rule.asked;
      expect(actor).to.deep.include({ ...alice, authenticated: true, attributes: { tier: 'basic' } });
      expect(actor.authn).to.deep.include({ method: 'password', strategy: 'local' });
    });

    for (const [code, status] of [
      ['forbidden', 403],
      ['protected_role', 403],
      ['escalation', 403],
      ['not_found', 404],
    ] as const) {
      it(`with the rule refusing ${code}, the route answers ${status} ${code}, unaudited, and no other hook runs`, async () => {
        rule.verdict = () => ({ ok: false, code });
        const res = await endSessions();
        expect(res.status).to.eq(status);
        expect(res.body).to.have.property('error', code);
        expect(res.body).to.not.have.property('code');
        expect(res.headers['cache-control']).to.eq('no-store');
        expect(await live(held)).to.eq(true);
        expect(hook.calls()).to.deep.eq([]);
        expect(events.all()).to.deep.eq([]);
      });
    }

    it('a rule that throws fails the route closed: 403 hook_error, nothing revoked', async () => {
      rule.verdict = () => {
        throw new Error('store down');
      };
      expectRefused(await endSessions(), 403, 'hook_error');
      expect(await live(held)).to.eq(true);
    });

    it('POST mfa-reset answers { reset: false } when the MFA service refused it', async () => {
      mfa.adminReset.resolves({ reset: false });
      const res = await send('POST', `/authn/admin/users/${TARGET.id}/mfa-reset`);
      expect(res.status, res.text).to.eq(200);
      expect(res.body).to.deep.eq({ reset: false });
      expect(mfa.adminReset.firstCall.args.slice(0, 2)).to.deep.eq([alice, TARGET]);
    });
  });

  describe('POST /auth/code/request', () => {
    const LOGIN = 'alice@example.test';
    const requestCode = () => send('POST', '/auth/code/request', { login: LOGIN }, false);

    beforeEach(() => {
      passwords.requestCode.resolves({ status: 'accepted' });
    });

    it('a hook writing ctx.ip in place does not reach the throttled requestCode', async () => {
      tamper('authn.code.request', [[(i) => i.ctx, { ip: '203.0.113.9' }]]);
      expect((await requestCode()).status).to.eq(202);
      expect(passwords.requestCode.args.map(([login, ctx]) => [login, ctx.ip])).to.deep.eq([[LOGIN, IP]]);
      expectNoWriteLanded(1);
    });

    it('refused answers the accepted body and sends nothing; only the audit tells', async () => {
      hook.refuse('authn.code.request', CODE);
      const res = await requestCode();
      expect(res.status).to.eq(202);
      expect(res.body).to.deep.eq({ Ok: true });
      expect(passwords.requestCode.callCount).to.eq(0);
      expect(audited()).to.deep.eq([['code.request', 'failure', `hook:${CODE}`]]);
    });
  });

  describe('services that refuse through their hooks', () => {
    const TOKEN = () => ({ name: 'ci', expiresAt: new Date(Date.now() + 86_400_000).toISOString() });
    const refusedBy = (action: string) => new ActionRefused(action, CODE);

    for (const [method, path, body, script, status] of [
      ['POST', '/user/passkeys', () => ({ challengeId: 'c-1', response: { id: 'x', type: 'public-key', response: {} } }), () => passkeys.register.rejects(refusedBy('authn.passkey.register')), 403],
      ['DELETE', '/user/passkeys/cred-1', () => undefined, () => passkeys.remove.rejects(refusedBy('authn.passkey.revoke')), 403],
      ['POST', '/user/tokens', TOKEN, () => tokens.create.rejects(refusedBy('authn.token.create')), 403],
      ['DELETE', '/user/tokens/token-1', () => undefined, () => tokens.revoke.rejects(refusedBy('authn.token.revoke')), 403],
      ['POST', '/user/keys', () => ({ jwk: generateKeyPair('EdDSA').publicJwk, proof: { challengeId: 'c-1', signature: 's-1' } }), () => keys.register.resolves({ ok: false, code: 'refused', refusal: CODE }), 403],
      ['POST', '/user/mfa', () => undefined, () => mfa.begin.rejects(refusedBy('authn.mfa.enrol.begin')), 403],
      ['PATCH', '/user/password', () => ({ oldPassword: 'Old-Password-1', password: 'New-Password-2' }), () => passwords.change.resolves({ status: 'refused', code: CODE }), 400],
    ] as const) {
      it(`${method} ${path} answers ${status} { code }`, async () => {
        script();
        expectRefused(await send(method, path, body()), status);
      });
    }

    it('a refusal of another action than the route runs is not answered as the route refusal', async () => {
      tokens.create.rejects(refusedBy('users.create'));
      const res = await send('POST', '/user/tokens', TOKEN());
      expect(res.status, res.text).to.eq(500);
      expect(res.body).to.not.have.property('error');
    });
  });

  describe('authn.request', () => {
    const probe = () => send('GET', `/${AUTHN_PROBE_PATH}?q=1`);
    let shipped: unknown;

    beforeEach(async () => {
      await sessions.set(session, 'ActiveRole', 'viewer');
      shipped = app.config.get('authn.http.hooks.request');
      app.config.set('authn.http.hooks.request', true);
    });

    afterEach(() => app.config.set('authn.http.hooks.request', shipped));

    it('is off by default: the hook is not called', async () => {
      app.config.set('authn.http.hooks.request', shipped);
      hook.refuse('authn.request', CODE);
      expect((await probe()).status).to.eq(200);
      expect(hook.calls('authn.request')).to.deep.eq([]);
    });

    it('on, a refusal answers 403 { code } and is audited as request.refuse', async () => {
      hook.refuse('authn.request', CODE);
      expectRefused(await probe());
      expect(hook.calls('authn.request')[0].input).to.deep.include({ method: 'GET', path: `/${AUTHN_PROBE_PATH}`, ip: IP });
      expect(audited()).to.deep.eq([['request.refuse', 'failure', `hook:${CODE}`]]);
      expect(events.all()[0].identity).to.deep.eq(alice);
    });

    it('on, a hook changes nothing of the principal the request gets, also one whose identity cannot be cloned', async () => {
      tamper('authn.request', principalWrites((input) => input.principal));
      const res = await probe();
      expect(res.status, res.text).to.eq(200);
      expect((res.body as { principal: unknown }).principal).to.deep.include({ id: alice.id, ceiling: { roles: ['viewer'] }, attributes: { tier: 'basic' } });
      expectNoWriteLanded(4);
    });

    it('on, a request the hooks allow gets its principal', async () => {
      expect((await probe()).body).to.have.nested.property('principal.id', alice.id);
      expect(hook.calls('authn.request').map((c) => c.phase)).to.deep.eq(['before', 'after']);
    });
  });
});
