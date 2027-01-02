/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call -- the assertions read untyped JSON answers */
import { expect } from 'chai';
import sinon from 'sinon';
import { randomUUID } from 'node:crypto';

import { AUTHN_FAILURE_BODY } from '../../../src/v3/index.js';
import { SessionCookies } from '../../../src/session-cookie.js';
import { AUTHN_PROBE_PATH } from '../../v3/probe.js';
import { DI } from '@spinajs/di';
import { AuthnService, SessionIssuer } from '@spinajs/authn/contracts';

import { Client, V3AppResponseExtension, V3AppSessionStartHook, clearLog, config, cookieName, events, logLines, loggedIn, loggedInAal2, passwordStrategy, resetRecorders, roles, seedUser, sessionSetCookie, step, throttle, tokens } from '../app.js';
import type { Res } from '../app.js';

interface ProbeAnswer {
  principal: { id: string } | null;
  clientIp: string | null;
}

/** The body of a login, MFA or whoami answer. */
interface AuthnAnswer {
  Identity: unknown;
  Authn: unknown;
  Access: { roles: string[] | null };
}

interface ActiveRoleAnswer {
  ActiveRole: string | null;
  Roles: { role: string }[];
}

const probe = async (c: Client): Promise<ProbeAnswer> => {
  const body: ProbeAnswer = (await c.get(`/${AUTHN_PROBE_PATH}`)).body;
  return body;
};

const activeRole = async (c: Client): Promise<ActiveRoleAnswer> => {
  const body: ActiveRoleAnswer = (await c.get('/auth/active-role')).body;
  return body;
};

function expectA02(res: Res, label: string): void {
  expect(res.status, label).to.eq(401);
  expect(res.body, label).to.deep.eq(AUTHN_FAILURE_BODY);
  expect(res.headers['retry-after'], label).to.eq(undefined);
}

export function loginSuite(): void {
  beforeEach(resetRecorders);

  describe('POST /auth/login', () => {
    it('logs in: the session cookie, the principal summary and the login extensions; the client ip and user agent are stored', async () => {
      const u = await seedUser();
      const c = new Client();
      const res = await c.post('/auth/login', { login: u.login, password: u.password }, { 'User-Agent': 'v3-app-browser' });
      expect(res.status, JSON.stringify(res.body)).to.eq(200);
      const body: AuthnAnswer = res.body;
      expect(body.Identity).to.deep.eq({ type: 'user', id: u.ref.id });
      expect(body.Authn).to.include({ method: 'password', strategy: 'local', assurance: 'aal1' });
      expect(body.Access).to.deep.eq({ kind: 'login', id: u.ref.id, roles: null });
      expect(V3AppResponseExtension.calls.map((x) => x.kind)).to.deep.eq(['login']);
      expect(res.headers['cache-control']).to.eq('no-store');
      expect(JSON.stringify(res.body)).to.not.include(c.sessionId!);

      const p = await probe(c);
      expect(p.principal?.id).to.eq(u.ref.id);
      const sessions: Record<string, unknown>[] = (await c.get('/user/sessions')).body;
      expect(sessions).to.have.length(1);
      expect(sessions[0]).to.include({ Ip: p.clientIp, UserAgent: 'v3-app-browser', Current: true });
    });

    it('a session that ends before the login is answered gives 401 without a cookie, no server error', async () => {
      const u = await seedUser();
      const issuer = await DI.resolve<SessionIssuer>(SessionIssuer);
      const authn = await DI.resolve<AuthnService>(AuthnService);
      const authenticate = authn.authenticate.bind(authn);
      const ended = sinon.stub(authn, 'authenticate').callsFake(async (...args) => {
        const result = await authenticate(...args);
        if (result.status === 'success') await issuer.revoke(result.session!);
        return result;
      });
      try {
        const res = await new Client().post('/auth/login', { login: u.login, password: u.password });
        expect([res.status, (res.body as { error?: unknown }).error]).to.deep.eq([401, 'unauthenticated']);
        expect(sessionSetCookie(res)).to.eq(undefined);
      } finally {
        ended.restore();
      }
    });

    it('passes ctx.ip from ClientIp and purpose login to the authentication', async () => {
      const u = await seedUser();
      const c = await loggedIn(u);
      const ip = (await probe(c)).clientIp;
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
      expect([...ck.attrs.keys()]).to.include.members(['secure', 'httponly', 'path', 'samesite']);
      expect(ck.attrs.get('path')).to.eq('/');
      expect(ck.attrs.get('samesite')?.toLowerCase()).to.eq('strict');
      expect([...ck.attrs.keys()]).to.not.include.members(['domain', 'max-age', 'expires']);
    });

    it('the session cookie under APP_ENV test: ssid without Secure, still HttpOnly and SameSite=Strict', async () => {
      const u = await seedUser();
      const cookies = DI.get(SessionCookies)!;
      config().set('process.env.APP_ENV', 'test');
      // the service reads the env at boot
      cookies.resolve();
      try {
        const res = await new Client().post('/auth/login', { login: u.login, password: u.password });
        expect(res.status).to.eq(200);
        expect(cookieName()).to.eq('ssid');
        const ck = sessionSetCookie(res)!;
        expect(ck, res.setCookie.join(' | ')).to.not.eq(undefined);
        expect([...ck.attrs.keys()]).to.include.members(['httponly', 'samesite']);
        expect([...ck.attrs.keys()]).to.not.include('secure');
      } finally {
        config().set('process.env.APP_ENV', 'development');
        cookies.resolve();
      }
    });

    it('revokes the session the caller already holds', async () => {
      const u = await seedUser();
      const c = await loggedIn(u);
      const first = c.cookie;
      expect((await c.post('/auth/login', { login: u.login, password: u.password })).status).to.eq(200);
      expect(c.cookie).to.not.eq(first);
      expect((await new Client(first!).get('/auth')).status).to.eq(401);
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
          expectA02(res, row.label);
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
        expect(res.status).to.eq(401);
        expect(res.body).to.deep.eq(AUTHN_FAILURE_BODY);
        expect(res.headers['retry-after']).to.eq('7');
        expect(passwordStrategy.verifyCalls, 'a throttled attempt verifies nothing').to.have.length(0);
      });

      it('a failed login of a caller holding a session ends that session and clears its cookie', async () => {
        const u = await seedUser();
        const c = await loggedIn(u);
        const held = c.cookie;
        const res = await c.post('/auth/login', { login: u.login, password: 'Wrong-Pass-9876' });
        expectA02(res, 'held session');
        expect(sessionSetCookie(res)?.value, 'the cookie is cleared').to.eq('');
        expect((await new Client(held!).get('/auth')).status).to.eq(401);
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

  describe('authn.session.start: the initial active role', () => {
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
      const body: AuthnAnswer = res.body;
      expect(body.Access).to.deep.eq({ kind: 'login', id: u.ref.id, roles: null });
      expect(V3AppSessionStartHook.calls.map((x) => [x.kind, x.principal.id])).to.deep.eq([['login', u.ref.id]]);
      expect(V3AppSessionStartHook.calls[0].session.state).to.eq('active');
      expect((await activeRole(c)).ActiveRole).to.eq(null);
    });

    it('the ceiling a hook answers at login becomes the ActiveRole: the answer, GET /auth/active-role and later requests are narrowed', async () => {
      V3AppSessionStartHook.answer = first('a');
      const u = await holdingBAndA();
      const c = new Client();
      const res = await c.post('/auth/login', { login: u.login, password: u.password });
      expect(res.status, JSON.stringify(res.body)).to.eq(200);
      const body: AuthnAnswer = res.body;
      expect(body.Access).to.deep.eq({ kind: 'login', id: u.ref.id, roles: ['a'] });
      const state = await activeRole(c);
      expect(state.ActiveRole).to.eq('a');
      expect(state.Roles.map((r) => r.role)).to.deep.eq(['b', 'a']);
      const whoami: AuthnAnswer = (await c.get('/auth')).body;
      expect(whoami.Access.roles).to.deep.eq(['a']);
    });

    it('a pending login asks no hook; the MFA completion does, with the same effect', async () => {
      V3AppSessionStartHook.answer = first('a');
      const u = await holdingBAndA();
      step.enrol(u.ref);
      const c = new Client();
      const pending = await c.post('/auth/login', { login: u.login, password: u.password });
      expect(pending.body.MfaRequired).to.deep.eq(['totp']);
      expect(V3AppSessionStartHook.calls, 'no hook sees a pending session').to.deep.eq([]);
      const verified = await c.post('/auth/mfa/verify', { code: step.nextCode(u.ref) });
      expect(verified.status, JSON.stringify(verified.body)).to.eq(200);
      expect(verified.body.Access).to.deep.eq({ kind: 'mfa', id: u.ref.id, roles: ['a'] });
      expect(V3AppSessionStartHook.calls.map((x) => x.kind)).to.deep.eq(['mfa']);
      expect((await c.get('/auth/active-role')).body.ActiveRole).to.eq('a');
    });

    it('a ceiling of no role narrows to none', async () => {
      V3AppSessionStartHook.answer = () => ({ roles: [] });
      const u = await holdingBAndA();
      const c = new Client();
      const res = await c.post('/auth/login', { login: u.login, password: u.password });
      expect(res.body.Access.roles).to.deep.eq([]);
      expect((await c.get('/auth/active-role')).body.ActiveRole).to.eq('');
    });

    const BAD: [string, () => ReturnType<NonNullable<typeof V3AppSessionStartHook.answer>>][] = [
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
        V3AppSessionStartHook.answer = answer;
        const u = await holdingBAndA();
        const res = await new Client().post('/auth/login', { login: u.login, password: u.password });
        expect(res.status, JSON.stringify(res.body)).to.eq(401);
        expect(res.body).to.deep.eq(AUTHN_FAILURE_BODY);
        expect(sessionSetCookie(res), 'no session cookie').to.eq(undefined);
        expect(await sessionsOf(u), 'the session is gone').to.deep.eq([]);
      });
    }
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

      const { Authn } = res.body as { Authn: { assurance: string; mfa: string[]; authenticatedAt: string } };
      expect([Authn.assurance, Authn.mfa], 'a re-authentication keeps the assurance').to.deep.eq(['aal2', ['totp']]);
      expect(Date.parse(Authn.authenticatedAt)).to.be.within(before, Date.now());
      expect((await activeRole(c)).ActiveRole).to.eq('editor');

      const reauth = throttle.attempts.filter((a) => a.flow === 'reauth');
      expect(reauth).to.have.length(1);
      expect(reauth[0].ctx).to.include({ purpose: 'reauth', ip: (await probe(c)).clientIp });
    });

    it('a wrong password answers the one failure body without a cookie, and the session stays', async () => {
      const c = await loggedIn(await seedUser());
      const res = await c.post('/auth/reauth', { password: 'Wrong-Pass-9876' });
      expectA02(res, 'wrong password');
      expect(sessionSetCookie(res)).to.eq(undefined);
      expect((await c.get('/auth')).status).to.eq(200);
    });

    it('a session that ends while the password is checked answers 401 unauthenticated and is not issued again', async () => {
      const u = await seedUser();
      const c = await loggedIn(u);
      const other = new Client(c.cookie!);
      const verify = passwordStrategy.verify.bind(passwordStrategy);
      passwordStrategy.verify = async (...args) => {
        expect((await other.post('/auth/logout')).status).to.eq(200);
        return verify(...args);
      };
      try {
        const res = await c.post('/auth/reauth', { password: u.password });
        expect([res.status, (res.body as { error?: string }).error]).to.deep.eq([401, 'unauthenticated']);
      } finally {
        passwordStrategy.verify = verify;
      }
      expect(await (await DI.resolve(SessionIssuer)).list(u.ref)).to.deep.eq([]);
    });
  });

  describe('GET /auth (whoami)', () => {
    it('401 without a session or principal', async () => {
      const res = await new Client().get('/auth');
      expect(res.status).to.eq(401);
      expect(res.body.error).to.eq('unauthenticated');
    });

    it('an active session: the principal summary and the whoami extensions', async () => {
      const u = await seedUser();
      const c = await loggedIn(u);
      resetRecorders();
      const res = await c.get('/auth');
      expect(res.status).to.eq(200);
      expect(res.body.Identity).to.deep.eq({ type: 'user', id: u.ref.id });
      expect(res.body.Authn).to.include({ assurance: 'aal1' });
      expect(res.body.Authn).to.not.have.property('sessionHandle');
      expect(res.body.Access).to.include({ kind: 'whoami' });
      expect(V3AppResponseExtension.calls.map((x) => x.kind)).to.deep.eq(['whoami']);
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
      expect(V3AppResponseExtension.calls, 'no extension sees a pending session').to.deep.eq([]);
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
      expect(ck.attrs.has('expires') || ck.attrs.get('max-age') === '0', res.setCookie.join(' | ')).to.eq(true);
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
      step.enrol(u.ref);
      const c = new Client();
      await c.post('/auth/login', { login: u.login, password: u.password });
      const held = c.cookie!;
      expect((await c.post('/auth/logout')).status).to.eq(200);
      expect((await new Client(held).post('/auth/mfa/verify', { code: step.nextCode(u.ref) })).status).to.eq(401);
    });

    it('401 without a session', async () => {
      expect((await new Client().post('/auth/logout')).status).to.eq(401);
    });

    it('a per-request credential has no session to end: 401', async () => {
      const u = await seedUser();
      const token = `spt_${randomUUID()}`;
      tokens.set(token, u.ref);
      expect((await new Client().post('/auth/logout', undefined, { Authorization: `Bearer ${token}` })).status).to.eq(401);
    });
  });

  describe('a request body that is not valid JSON', () => {
    const json = { 'Content-Type': 'application/json' };

    function expectNowhere(res: Res, secrets: string[]): void {
      const log = logLines().join('\n');
      for (const secret of secrets) {
        expect(res.text, 'response').to.not.include(secret);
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
        expect(res.status, res.text).to.eq(400);
        expectNowhere(res, [secret]);
      });
    }

    it('PATCH /user/password with currentPassword and newPassword: 400, neither in the answer nor the log', async () => {
      const c = await loggedIn(await seedUser());
      clearLog();
      const res = await c.patch('/user/password', '{"currentPassword":"Zq7curPwRt5","newPassword":Zq7newPw}', json);
      expect(res.status, res.text).to.eq(400);
      expectNowhere(res, ['Zq7curPwRt5', 'Zq7newPw']);
    });
  });
}
