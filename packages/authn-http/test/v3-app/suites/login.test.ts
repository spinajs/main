import 'mocha';
import { expect } from 'chai';
import { randomUUID } from 'node:crypto';
import { DI } from '@spinajs/di';
import { SessionIssuer } from '@spinajs/authn/contracts';
import type { Ceiling, Principal, SessionHandle } from '@spinajs/authn/contracts';
import type {} from '@spinajs/authn/hooks';
import { isCleared } from '@spinajs/authn-testing';
import { ActionHook } from '@spinajs/hooks';
import type { ActionPattern, BeforeContext } from '@spinajs/hooks';
import { isNonEmptyString } from '@spinajs/util';
import type { HttpResponse } from '@spinajs/authn-testing';

import { expectFailureBody, expectRefused } from '../answers.js';
import { Client, bind, clearLog, config, cookieName, events, fakeTokenOf, guard, isRows, loggedIn, loggedInAal2, loggedInPending, logLines, passwordStrategy, probe, read, resetRecorders, roles, rowsOf, seedUser, sessionSetCookie, startApp, step, stopApp, throttle, withToken } from '../app.js';

const activeRole = async (c: Client) => (await c.get('/auth/active-role')).body;

/** A before hook on authn.session.start that sets the ceiling `answer` gives (none by default, the 3.0.1 behaviour) and records the calls. */
class SessionStartHook extends ActionHook<'authn.session.start'> {
  public answer: ((kind: 'login' | 'mfa', principal: Principal) => Ceiling | undefined) | undefined;
  public readonly calls: { kind: 'login' | 'mfa'; session: SessionHandle; principal: Principal }[] = [];

  readonly actions: readonly ActionPattern[] = ['authn.session.start'];

  public before(ctx: BeforeContext<'authn.session.start'>): void {
    const { kind, session, principal } = ctx.input;
    this.calls.push({ kind, session, principal });
    const ceiling = this.answer?.(kind, principal);
    if (ceiling !== undefined) ctx.input.ceiling = ceiling;
  }
}

describe('login, logout, whoami', function () {
  this.timeout(60000);

  before(() => startApp());
  after(stopApp);

  beforeEach(resetRecorders);

  describe('POST /auth/login', () => {
    it('logs in: the session cookie, the principal summary and the login extensions; the client ip and user agent are stored', async () => {
      const u = await seedUser();
      const c = new Client();
      const res = await c.post('/auth/login', { login: u.login, password: u.password }, { 'User-Agent': 'v3-app-browser' });
      expect(res.status, JSON.stringify(res.body)).to.eq(200);
      expect(res.body).to.have.deep.property('Identity', { type: 'user', id: u.ref.id });
      expect(res.body).to.have.property('Authn').that.includes({ method: 'password', strategy: 'local', assurance: 'aal1' });
      expect(res.body).to.have.deep.property('Access', { kind: 'login', id: u.ref.id, roles: null });
      expect(res.headers['cache-control']).to.eq('no-store');
      expect(JSON.stringify(res.body)).to.not.include(c.sessionId!);

      const p = await probe(c);
      expect(p).to.have.nested.property('principal.id', u.ref.id);
      const sessions = rowsOf(await c.get('/user/sessions'));
      expect(sessions).to.have.length(1);
      expect(sessions[0]).to.include({ Ip: read(p, isNonEmptyString, 'clientIp'), UserAgent: 'v3-app-browser', Current: true });
    });

    it('passes ctx.ip from ClientIp and purpose login to the authentication', async () => {
      const u = await seedUser();
      const c = await loggedIn(u);
      const ip = read(await probe(c), isNonEmptyString, 'clientIp');
      const login = throttle.attempts.filter((a) => a.flow === 'login');
      expect(login).to.have.length(1);
      expect(login[0].ctx).to.include({ ip, purpose: 'login' });
    });

    it('SR-16 the session cookie without any app env: __Host-ssid, Secure, HttpOnly, SameSite=Strict, Path=/, no Domain, no lifetime (D7)', async () => {
      expect(config().get('process.env.APP_ENV'), 'the configuration fell back on its own').to.eq('development');
      const u = await seedUser();
      const res = await new Client().post('/auth/login', { login: u.login, password: u.password });
      expect(cookieName()).to.eq('__Host-ssid');
      const ck = sessionSetCookie(res)!;
      expect(ck, res.setCookie.join(' | ')).to.not.eq(undefined);
      expect(Object.keys(ck.attributes)).to.include.members(['secure', 'httponly', 'path', 'samesite']);
      expect(ck.attributes.path).to.eq('/');
      expect(String(ck.attributes.samesite).toLowerCase()).to.eq('strict');
      expect(Object.keys(ck.attributes)).to.not.include.members(['domain', 'max-age', 'expires']);
    });

    it('the session cookie under APP_ENV test: ssid without Secure, still HttpOnly and SameSite=Strict', async () => {
      const u = await seedUser();
      config().set('process.env.APP_ENV', 'test');
      try {
        const res = await new Client().post('/auth/login', { login: u.login, password: u.password });
        expect(res.status).to.eq(200);
        expect(cookieName()).to.eq('ssid');
        const ck = sessionSetCookie(res)!;
        expect(ck, res.setCookie.join(' | ')).to.not.eq(undefined);
        expect(Object.keys(ck.attributes)).to.include.members(['httponly', 'samesite']);
        expect(Object.keys(ck.attributes)).to.not.include('secure');
      } finally {
        config().set('process.env.APP_ENV', 'development');
      }
    });

    it('revokes the session the caller already holds', async () => {
      const u = await seedUser();
      const c = await loggedIn(u);
      const first = c.cookie;
      expect((await c.post('/auth/login', { login: u.login, password: u.password })).status).to.eq(200);
      expect(c.cookie).to.not.eq(first);
      expect((await new Client(first).get('/auth')).status).to.eq(401);
      const revoked = events.ofType('session.revoke');
      expect(revoked, 'audited').to.have.length(1);
      expect(revoked[0]).to.include({ outcome: 'success', reason: 'login' });
      expect(revoked[0].identity).to.deep.eq(u.ref);
    });

    describe('A02 one failure answer', () => {
      const ROWS: { label: string; status?: NonNullable<Parameters<typeof seedUser>[0]>['status']; body: (u: { login: string; password: string }) => unknown }[] = [
        { label: 'unknown account', body: () => ({ login: `nobody-${randomUUID()}@example.test`, password: 'Wrong-Pass-9876' }) },
        { label: 'wrong password', body: (u) => ({ login: u.login, password: 'Wrong-Pass-9876' }) },
        { label: 'banned', status: { banned: true }, body: (u) => ({ login: u.login, password: u.password }) },
        { label: 'inactive', status: { active: false }, body: (u) => ({ login: u.login, password: u.password }) },
        { label: 'deleted', status: { deleted: true }, body: (u) => ({ login: u.login, password: u.password }) },
        { label: 'no password', body: (u) => ({ login: u.login }) },
        { label: 'no body', body: () => undefined },
        { label: 'a login that is not a string', body: (u) => ({ login: [u.login], password: u.password }) },
        { label: 'a login over 1024 characters', body: (u) => ({ login: 'x'.repeat(1025), password: u.password }) },
        { label: 'a password over 1024 characters', body: (u) => ({ login: u.login, password: 'p'.repeat(1025) }) },
      ];

      for (const row of ROWS) {
        it(`answers 401 with the one failure body: ${row.label}`, async () => {
          const u = await seedUser(row.status ? { status: row.status } : {});
          const c = new Client();
          const res = await c.post('/auth/login', row.body(u));
          expectFailureBody(res, { label: row.label });
          expect(sessionSetCookie(res), 'no session cookie').to.eq(undefined);
          expect(res.body).to.deep.eq({ error: { code: 'E_AUTH_FAILED', message: 'login or password incorrect' }, message: 'login or password incorrect' });
        });
      }

      it('over-long values and malformed bodies reach no strategy; the IP gate counts them on the ip key alone (V8)', async () => {
        const u = await seedUser();
        await new Client().post('/auth/login', { login: 'x'.repeat(1025), password: u.password });
        await new Client().post('/auth/login', { login: u.login, password: 'p'.repeat(1025) });
        await new Client().post('/auth/login', { login: 42, password: u.password });
        expect(passwordStrategy.verifyCalls).to.have.length(0);
        expect(throttle.attempts.map((x) => x.keys.map((k) => k.kind))).to.deep.eq([['ip'], ['ip'], ['ip']]);
      });

      it('a throttled login answers the same body with Retry-After from retryAfterSeconds (A06)', async () => {
        const u = await seedUser();
        throttle.refuse(7);
        const res = await new Client().post('/auth/login', { login: u.login, password: u.password });
        expectFailureBody(res, { retryAfter: '7' });
        expect(passwordStrategy.verifyCalls, 'a throttled attempt verifies nothing').to.have.length(0);
      });

      it('a failed login of a caller holding a session ends that session and clears its cookie', async () => {
        const u = await seedUser();
        const c = await loggedIn(u);
        const held = c.cookie;
        const res = await c.post('/auth/login', { login: u.login, password: 'Wrong-Pass-9876' });
        expectFailureBody(res, { label: 'held session' });
        expect(sessionSetCookie(res)?.value, 'the cookie is cleared').to.eq('');
        expect((await new Client(held).get('/auth')).status).to.eq(401);
      });
    });

    it('SR-19 the login never logs the submitted login string', async () => {
      const u = await seedUser();
      const unknown = `sr19-${randomUUID()}@example.test`;
      clearLog();
      await new Client().post('/auth/login', { login: unknown, password: 'Wrong-Pass-9876' });
      await new Client().post('/auth/login', { login: u.login, password: 'Wrong-Pass-9876' });
      await new Client().post('/auth/login', { login: u.login, password: u.password });
      await new Client().post('/auth/login', { login: `${unknown}${'y'.repeat(1100)}`, password: 'x' });
      const lines = logLines();
      expect(lines.length, 'the log target records').to.be.greaterThan(0);
      for (const needle of [unknown, u.login, 'Wrong-Pass-9876', u.password]) {
        expect(lines.filter((l) => l.includes(needle)), needle).to.deep.eq([]);
      }
    });
  });

  describe('POST /auth/reauth', () => {
    it('moves the session to a new id with its assurance and active role, and answers authenticatedAt without caching', async () => {
      const u = await seedUser();
      await roles.grant(u.ref, [{ role: 'editor', requirePassword: false }]);
      const c = await loggedInAal2(u);
      expect((await c.post('/auth/active-role', { role: 'editor' })).status).to.eq(200);
      const held = c.cookie!;
      resetRecorders();
      const before = Date.now();
      const res = await c.post('/auth/reauth', { password: u.password });
      expect(res.status, JSON.stringify(res.body)).to.eq(200);
      expect(res.headers['cache-control']).to.eq('no-store');
      expect(c.cookie).to.not.eq(held);
      expect((await new Client(held).get('/auth')).status, 'the old id is dead').to.eq(401);

      expect(res.body, 'a re-authentication keeps the assurance').to.have.property('Authn').that.deep.includes({ assurance: 'aal2', mfa: ['totp'] });
      expect(Date.parse(read(res.body, isNonEmptyString, 'Authn.authenticatedAt'))).to.be.within(before, Date.now());
      expect(await activeRole(c)).to.have.property('ActiveRole', 'editor');

      const reauth = throttle.attempts.filter((a) => a.flow === 'reauth');
      expect(reauth).to.have.length(1);
      expect(reauth[0].ctx).to.include({ purpose: 'reauth', ip: read(await probe(c), isNonEmptyString, 'clientIp') });
    });

    it('a wrong password answers the one failure body without a cookie, and the session stays', async () => {
      const c = await loggedIn(await seedUser());
      const res = await c.post('/auth/reauth', { password: 'Wrong-Pass-9876' });
      expectFailureBody(res, { label: 'wrong password' });
      expect(sessionSetCookie(res)).to.eq(undefined);
      expect((await c.get('/auth')).status).to.eq(200);
    });

    it('an impersonation answers 403 impersonating and verifies nothing', async () => {
      await guard.allowAll();
      const target = await seedUser();
      const admin = await seedUser();
      const c = await loggedInAal2(admin);
      expect((await c.post('/auth/impersonate', { target: target.ref.id, password: admin.password })).status).to.eq(200);
      resetRecorders();
      const res = await c.post('/auth/reauth', { password: target.password });
      expectRefused(res, 403, 'impersonating');
      expect(passwordStrategy.verifyCalls).to.have.length(0);
    });

    it('a session that ends while the password is checked answers 401 unauthenticated and is not issued again', async () => {
      const u = await seedUser();
      const c = await loggedIn(u);
      const other = new Client(c.cookie);
      const verify = passwordStrategy.verify.bind(passwordStrategy);
      passwordStrategy.verify = async (...args) => {
        expect((await other.post('/auth/logout')).status).to.eq(200);
        return verify(...args);
      };
      try {
        const res = await c.post('/auth/reauth', { password: u.password });
        expectRefused(res, 401, 'unauthenticated');
      } finally {
        passwordStrategy.verify = verify;
      }
      expect(await (await DI.resolve(SessionIssuer)).list(u.ref)).to.deep.eq([]);
    });
  });

  describe('GET /auth (whoami)', () => {
    it('401 without a session or principal', async () => {
      const res = await new Client().get('/auth');
      expectRefused(res, 401, 'unauthenticated');
    });

    it('an active session: the principal summary and the whoami extensions', async () => {
      const u = await seedUser();
      const c = await loggedIn(u);
      resetRecorders();
      const res = await c.get('/auth');
      expect(res.status).to.eq(200);
      expect(res.body).to.have.deep.property('Identity', { type: 'user', id: u.ref.id });
      expect(res.body).to.have.property('Authn').that.includes({ assurance: 'aal1' });
      expect(res.body).to.have.property('Authn').that.does.not.have.property('sessionHandle');
      expect(res.body).to.have.deep.property('Access', { kind: 'whoami', id: u.ref.id, roles: null });
    });

    it('SR-07 pending login and whoami show only MfaRequired and MfaEnrol, empty for an enrolled user', async () => {
      const u = await seedUser();
      step.enrol(u.ref);
      const c = new Client();
      const login = await c.post('/auth/login', { login: u.login, password: u.password });
      expect(login.status).to.eq(200);
      expect(login.body).to.deep.eq({ MfaRequired: ['totp'], MfaEnrol: [] });
      resetRecorders();
      const res = await c.get('/auth');
      expect(res.status).to.eq(200);
      expect(res.body).to.deep.eq({ MfaRequired: ['totp'], MfaEnrol: [] });
    });
  });

  describe('POST /auth/logout', () => {
    it('A08 revokes the session, clears the cookie and the site data', async () => {
      const u = await seedUser();
      const c = await loggedIn(u);
      const held = c.cookie!;
      const res = await c.post('/auth/logout');
      expect(res.status).to.eq(200);
      const ck = sessionSetCookie(res)!;
      expect(ck.value).to.eq('');
      // isCleared() takes any empty value as cleared: with a value it judges the expiry, which makes the browser drop the cookie.
      expect(isCleared({ ...ck, value: 'any' }, new Date()), res.setCookie.join(' | ')).to.eq(true);
      expect(res.headers['clear-site-data']).to.eq('"cache", "cookies", "storage"');
      expect(res.headers['cache-control']).to.eq('no-store');
      expect((await new Client(held).get('/auth')).status).to.eq(401);
    });

    it('sends the Clear-Site-Data directives of authn.http.logout.clearSiteData, and no header for an empty list', async () => {
      try {
        config().set('authn.http.logout', { clearSiteData: ['cache', 'cookies'] });
        const narrowed = await (await loggedIn(await seedUser())).post('/auth/logout');
        expect(narrowed.status).to.eq(200);
        expect(narrowed.headers['clear-site-data']).to.eq('"cache", "cookies"');

        config().set('authn.http.logout.clearSiteData', []);
        const none = await (await loggedIn(await seedUser())).post('/auth/logout');
        expect(none.status).to.eq(200);
        expect(none.headers).to.not.have.property('clear-site-data');
        expect(sessionSetCookie(none)?.value, 'the cookie is still cleared').to.eq('');
      } finally {
        config().set('authn.http.logout.clearSiteData', ['cache', 'cookies', 'storage']);
      }
    });

    it('A21 the logout is audited: identity, hashed session handle, ip, user agent, never the raw id', async () => {
      const u = await seedUser();
      const c = await loggedIn(u);
      const raw = c.sessionId!;
      resetRecorders();
      await c.post('/auth/logout', undefined, { 'User-Agent': 'v3-app-logout' });
      const [e, ...more] = events.ofType('logout');
      expect(more).to.deep.eq([]);
      expect(e).to.include({ outcome: 'success', reason: 'logout', userAgent: 'v3-app-logout' });
      expect(e.identity).to.deep.eq(u.ref);
      expect(e.session).to.match(/^[0-9a-f]{64}$/);
      expect(e.ip).to.be.a('string');
      expect(events.ofType('impersonation.end'), 'no impersonation ended').to.deep.eq([]);
      expect(JSON.stringify(events.all())).to.not.include(raw);
    });

    it('a pending session may log out too', async () => {
      const u = await seedUser();
      const c = await loggedInPending(u);
      const held = c.cookie!;
      expect((await c.post('/auth/logout')).status).to.eq(200);
      expect((await new Client(held).post('/auth/mfa/verify', { code: step.nextCode(u.ref) })).status).to.eq(401);
    });

    it('401 without a session', async () => {
      expect((await new Client().post('/auth/logout')).status).to.eq(401);
    });

    it('a per-request credential has no session to end: 401', async () => {
      const u = await seedUser();
      expect((await withToken(fakeTokenOf(u.ref)).post('/auth/logout', undefined)).status).to.eq(401);
    });
  });

  describe('a request body that is not valid JSON', () => {
    const json = { 'Content-Type': 'application/json' };

    function expectNowhere(res: HttpResponse, secrets: string[]): void {
      const log = logLines().join('\n');
      for (const secret of secrets) {
        expect(JSON.stringify(res.body), 'response').to.not.include(secret);
        expect(log, 'log').to.not.include(secret);
      }
      expect(log, 'the parse failure is logged').to.include('entity.parse.failed');
    }

    for (const [name, raw, secret] of [
      ['a truncated password', '{"login":"a","password":"Zq7loginTrKw4', 'Zq7loginTrKw4'],
      ['an unquoted password', '{"login":"a","password":Zq7loginB}', 'Zq7loginB'],
    ]) {
      it(`POST /auth/login with ${name}: 400, the password in neither the answer nor the log`, async () => {
        clearLog();
        const res = await new Client().post('/auth/login', raw, json);
        expect(res.status, JSON.stringify(res.body)).to.eq(400);
        expectNowhere(res, [secret]);
      });
    }

    it('PATCH /user/password with currentPassword and newPassword: 400, neither in the answer nor the log', async () => {
      const c = await loggedIn(await seedUser());
      clearLog();
      const res = await c.patch('/user/password', '{"currentPassword":"Zq7curPwRt5","newPassword":Zq7newPw}', json);
      expect(res.status, JSON.stringify(res.body)).to.eq(400);
      expectNowhere(res, ['Zq7curPwRt5', 'Zq7newPw']);
    });
  });
});

describe('authn.session.start: the initial active role', function () {
  this.timeout(60000);
  let hook: SessionStartHook;

  beforeEach(() => {
    resetRecorders();
    hook = new SessionStartHook();
    return startApp({ register: (c) => bind(c, ActionHook, 'V3AppSessionStartHook', () => hook) });
  });
  afterEach(stopApp);

  const holdingBAndA = async () => {
    const u = await seedUser();
    await roles.grant(u.ref, [
      { role: 'b', requirePassword: true },
      { role: 'a', requirePassword: true },
    ]);
    return u;
  };
  const first = (role: string) => () => ({ roles: [role] });
  const sessionsOf = async (u: { ref: { type: string; id: string } }) => (await DI.resolve(SessionIssuer)).list(u.ref);

  it('no hook answers a ceiling: the login answer and the session keep every held role, as in 3.0.1', async () => {
    const u = await holdingBAndA();
    const c = new Client();
    const res = await c.post('/auth/login', { login: u.login, password: u.password });
    expect(res.status, JSON.stringify(res.body)).to.eq(200);
    expect(res.body).to.have.deep.property('Access', { kind: 'login', id: u.ref.id, roles: null });
    expect(hook.calls.map((x) => [x.kind, x.principal.id])).to.deep.eq([['login', u.ref.id]]);
    expect(hook.calls[0].session.state).to.eq('active');
    expect(await activeRole(c)).to.have.property('ActiveRole', null);
  });

  it('the ceiling a hook answers at login becomes the ActiveRole: the answer, GET /auth/active-role and later requests are narrowed', async () => {
    hook.answer = first('a');
    const u = await holdingBAndA();
    const c = new Client();
    const res = await c.post('/auth/login', { login: u.login, password: u.password });
    expect(res.status, JSON.stringify(res.body)).to.eq(200);
    expect(res.body).to.have.deep.property('Access', { kind: 'login', id: u.ref.id, roles: ['a'] });
    const state = await activeRole(c);
    expect(state).to.have.property('ActiveRole', 'a');
    expect(read(state, isRows, 'Roles').map((r) => r.role)).to.deep.eq(['b', 'a']);
    expect((await c.get('/auth')).body).to.have.deep.nested.property('Access.roles', ['a']);
  });

  it('a pending login asks no hook; the MFA completion does, with the same effect', async () => {
    hook.answer = first('a');
    const u = await holdingBAndA();
    step.enrol(u.ref);
    const c = new Client();
    const pending = await c.post('/auth/login', { login: u.login, password: u.password });
    expect(pending.body).to.have.deep.property('MfaRequired', ['totp']);
    expect(hook.calls, 'no hook sees a pending session').to.deep.eq([]);
    const verified = await c.post('/auth/mfa/verify', { code: step.nextCode(u.ref) });
    expect(verified.status, JSON.stringify(verified.body)).to.eq(200);
    expect(verified.body).to.have.deep.property('Access', { kind: 'mfa', id: u.ref.id, roles: ['a'] });
    expect(hook.calls.map((x) => x.kind)).to.deep.eq(['mfa']);
    expect((await c.get('/auth/active-role')).body).to.have.property('ActiveRole', 'a');
  });

  it('a ceiling of no role narrows to none', async () => {
    hook.answer = () => ({ roles: [] });
    const u = await holdingBAndA();
    const c = new Client();
    const res = await c.post('/auth/login', { login: u.login, password: u.password });
    expect(res.body).to.have.deep.nested.property('Access.roles', []);
    expect((await c.get('/auth/active-role')).body).to.have.property('ActiveRole', '');
  });

  const BAD: [string, () => ReturnType<NonNullable<SessionStartHook['answer']>>][] = [
    [
      'throws',
      () => {
        throw new Error('hook down');
      },
    ],
    ['answers two roles', () => ({ roles: ['a', 'b'] })],
    ['answers a permission ceiling', () => ({ roles: ['a'], permissions: ['doc:read'] })],
  ];
  for (const [label, answer] of BAD) {
    it(`a hook that ${label} fails the login as a wrong password does and ends the session it was asked about`, async () => {
      hook.answer = answer;
      const u = await holdingBAndA();
      const res = await new Client().post('/auth/login', { login: u.login, password: u.password });
      expectFailureBody(res);
      expect(sessionSetCookie(res), 'no session cookie').to.eq(undefined);
      expect(await sessionsOf(u), 'the session is gone').to.deep.eq([]);
    });
  }
});
