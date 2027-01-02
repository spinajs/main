import 'mocha';
import { expect } from 'chai';
import sinon from 'sinon';
import { MemoryTarget } from '@spinajs/log';
import { IMPERSONATION_BLOCK } from '@spinajs/authn';
import { AuthenticationStrategy, AuthnThrottle, IdentityStore, ImpersonationGuard, PasskeyChallengesFull, PasskeyService, PasswordService, PrincipalFactory, SessionIssuer } from '@spinajs/authn/contracts';
import type { AddressVerificationRequestResult, AddressVerificationResult, AuthnContext, AuthnFacts, IdentityRef, PasskeyCeremony } from '@spinajs/authn/contracts';
import { FakeIdentityStore, FakeImpersonationGuard, FakeStrategy, RecordingPrincipalFactory, RecordingThrottle } from '@spinajs/authn-testing';

import { AuthnPasskeyController } from '../../src/v3/controllers/AuthnPasskeyController.js';
import { AuthnVerificationController } from '../../src/v3/controllers/AuthnVerificationController.js';
import { bind, startHttpApp } from './app.js';
import type { HttpAnswer, HttpApp } from './app.js';

const IP = '192.0.2.7';
const RETRY_AFTER = 29;
const FACTS = (over: Partial<AuthnFacts> = {}): AuthnFacts => ({ method: 'password', strategy: 'local', assurance: 'aal1', mfa: [], authenticatedAt: new Date(), ...over });

describe('anonymous routes with an ip throttle', function () {
  this.timeout(30000);

  let app: HttpApp;
  let issuer: SessionIssuer;
  let throttle: RecordingThrottle;
  let user: IdentityRef;
  let admin: IdentityRef;
  // The parts of the two services that the routes call.
  const passwords = {
    requestVerification: sinon.stub<[IdentityRef, AuthnContext], Promise<AddressVerificationRequestResult>>(),
    redeemVerification: sinon.stub<[string, AuthnContext], Promise<AddressVerificationResult>>(),
  };
  const passkeys = { challenge: sinon.stub<[AuthnContext, IdentityRef?], Promise<PasskeyCeremony>>() };

  const post = (path: string, body: unknown, headers: Record<string, string> = {}): Promise<HttpAnswer> =>
    app.send(path, { method: 'POST', headers: { Origin: app.origin, 'X-Forwarded-For': IP, ...headers }, body });

  beforeEach(async () => {
    const identities = new FakeIdentityStore();
    user = identities.add({ login: 'alice' });
    admin = identities.add({ login: 'admin' });
    throttle = new RecordingThrottle();
    passwords.redeemVerification.reset();
    passkeys.challenge.reset();
    passkeys.challenge.resolves({ challengeId: 'cid', options: { challenge: 'abc' } });
    const strategy = new FakeStrategy({ name: 'webauthn', kinds: ['webauthn'], interactive: true, keys: () => [], verify: () => ({ ok: false, reason: 'invalid_credentials' }) });
    app = await startHttpApp({
      controllers: [AuthnVerificationController, AuthnPasskeyController],
      authn: { throttle: { service: 'RouteThrottle' }, strategies: [{ name: 'webauthn', service: 'RoutePasskeyStrategy' }] },
      http: { trustProxy: 1 },
      register: (c) => {
        bind(c, IdentityStore, 'RouteIdentities', identities);
        bind(c, PrincipalFactory, 'RoutePrincipals', new RecordingPrincipalFactory());
        bind(c, ImpersonationGuard, 'RouteImpersonationGuard', new FakeImpersonationGuard());
        bind(c, AuthnThrottle, 'RouteThrottle', throttle);
        bind(c, PasswordService, 'RoutePasswords', passwords);
        bind(c, PasskeyService, 'RoutePasskeys', passkeys);
        bind(c, AuthenticationStrategy, 'RoutePasskeyStrategy', strategy);
      },
    });
    issuer = await app.container.resolve(SessionIssuer);
  });

  afterEach(() => app?.dispose());

  describe('POST /auth/verify', () => {
    it('answers 429 with Retry-After when the service reports a throttled ip, and not invalid_secret', async () => {
      passwords.redeemVerification.resolves({ status: 'throttled', retryAfterSeconds: RETRY_AFTER });
      const res = await post('/auth/verify', { secret: 'some.secret' });
      expect(res.status).to.eq(429);
      expect(res.headers).to.include({ 'retry-after': String(RETRY_AFTER), 'cache-control': 'no-store' });
      expect(res.body).to.deep.include({ error: 'throttled' });
      expect(passwords.redeemVerification.firstCall.args[0]).to.eq('some.secret');
    });

    it('keeps the one invalid_secret answer for a refused secret', async () => {
      passwords.redeemVerification.resolves({ status: 'invalid' });
      const res = await post('/auth/verify', { secret: 'wrong' });
      expect(res.status).to.eq(400);
      expect(res.body).to.deep.include({ error: 'invalid_secret' });
    });
  });

  describe('POST /auth/passkeys/challenge', () => {
    const challenge = (body: unknown = {}, headers: Record<string, string> = {}) => post('/auth/passkeys/challenge', body, headers);

    /** The cookie of a session of `user`, or no header. */
    const SESSIONS = {
      'no session': async () => ({}),
      'a pending session': async () => ({ Cookie: app.cookie((await issuer.issue(user, FACTS(), { pending: { steps: ['webauthn'] } })).id) }),
      'an active session': async () => ({ Cookie: app.cookie((await issuer.issue(user, FACTS())).id) }),
      'an impersonation': async () => {
        const h = await issuer.issue(user, FACTS({ impersonator: admin }));
        await issuer.set(h, IMPERSONATION_BLOCK, { startedAt: new Date().toISOString() });
        return { Cookie: app.cookie(h.id) };
      },
    } satisfies Record<string, () => Promise<Record<string, string>>>;
    type SessionKind = keyof typeof SESSIONS;

    it('counts an anonymous caller in the login flow on its ip, IPv6 on the /64', async () => {
      for (const ip of [IP, '2001:db8::1', '2001:db8::ffff']) await challenge({}, { 'X-Forwarded-For': ip });
      expect(throttle.attempts.map(({ keys, flow }) => ({ keys, flow }))).to.deep.eq([IP, '2001:db8::/64', '2001:db8::/64'].map((value) => ({ keys: [{ kind: 'ip', value }], flow: 'login' })));
    });

    it('answers 429 with Retry-After to a throttled ip and issues no challenge', async () => {
      throttle.refuse(RETRY_AFTER);
      const res = await challenge();
      expect(res.status).to.eq(429);
      expect(res.headers).to.have.property('retry-after', String(RETRY_AFTER));
      expect(passkeys.challenge.callCount).to.eq(0);
    });

    for (const [session, body, bound] of [
      ['no session', {}, false],
      ['a pending session', {}, true],
      ['a pending session', { purpose: 'mfa' }, true],
      ['an active session', {}, false],
      ['an active session', { purpose: 'mfa' }, true],
      ['an active session', { purpose: 'mfa', identity: { type: 'user', id: 'u2' }, username: 'bob' }, true],
      ['an impersonation', {}, false],
    ] as [SessionKind, object, boolean][]) {
      it(`${session} with ${JSON.stringify(body)} gets ${bound ? 'an unthrottled challenge bound to its own identity' : 'the login challenge'}`, async () => {
        const res = await challenge(body, await SESSIONS[session]());
        expect(res.status, res.text).to.eq(200);
        expect(res.body).to.deep.eq({ challengeId: 'cid', options: { challenge: 'abc' } });
        expect(throttle.attempts).to.have.length(bound ? 0 : 1);
        expect(passkeys.challenge.firstCall.args[1]).to.deep.eq(bound ? user : undefined);
      });
    }

    for (const [session, status, error] of [
      ['no session', 401, 'unauthenticated'],
      ['an impersonation', 403, 'impersonating'],
    ] as const) {
      it(`${session} with purpose mfa is refused: ${status} ${error}`, async () => {
        const res = await challenge({ purpose: 'mfa' }, await SESSIONS[session]());
        expect(res.status).to.eq(status);
        expect(res.body).to.have.property('error', error);
        expect(passkeys.challenge.callCount).to.eq(0);
      });
    }

    it('another purpose answers 400 invalid_purpose', async () => {
      const res = await challenge({ purpose: 'login' }, await SESSIONS['an active session']());
      expect(res.status).to.eq(400);
      expect(res.body).to.deep.include({ error: 'invalid_purpose' });
      expect(passkeys.challenge.callCount).to.eq(0);
    });

    for (const session of ['a pending session', 'an active session'] as const) {
      it(`answers 503 with Retry-After to the step challenge of ${session} when the challenge store is full`, async () => {
        passkeys.challenge.rejects(new PasskeyChallengesFull());
        const res = await challenge({ purpose: 'mfa' }, await SESSIONS[session]());
        expect(res.status).to.eq(503);
        expect(res.headers).to.have.property('retry-after', '30');
        expect(res.body).to.deep.include({ error: 'challenge_store_full' });
      });
    }

    it('answers 503 with Retry-After when the challenge store is full, and logs it once until it recovers', async () => {
      const warnings = () => (app.container.get(MemoryTarget)?.getRecords() ?? []).filter((r) => String(r.Variables.message).startsWith('passkey challenge store is full'));
      const full = new PasskeyChallengesFull();
      passkeys.challenge.rejects(full);
      for (let i = 0; i < 3; i++) {
        const res = await challenge();
        expect(res.status, `call ${i + 1}`).to.eq(503);
        expect(res.headers).to.include({ 'cache-control': 'no-store', 'retry-after': '30' });
        expect(res.body).to.deep.include({ error: 'challenge_store_full' });
      }
      expect(warnings()).to.have.length(1);

      passkeys.challenge.resolves({ challengeId: 'cid', options: {} });
      expect((await challenge()).status).to.eq(200);
      passkeys.challenge.rejects(full);
      await challenge();
      expect(warnings(), 'logged again after the store recovered').to.have.length(2);
    });
  });
});
