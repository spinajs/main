import 'mocha';
import { expect } from 'chai';
import { randomBytes, randomUUID } from 'node:crypto';
import { Container } from '@spinajs/di';
import type { Class, IContainer } from '@spinajs/di';
import { AuthenticationFailed, Forbidden } from '@spinajs/exceptions';
import { getOwnPath } from '@spinajs/util';
import type { BasePolicy, IController, IRoute, IRouteParameter, Request } from '@spinajs/http';
import { AuthenticationStrategy, AuthnEventListener, AuthnThrottle, IMPERSONATION_BLOCK, IdentityStore, ImpersonationGuard, MfaEnrolmentMismatch, MfaPolicy, MfaStep, MfaStepNotListed, PasswordCredentialStore, PrincipalFactory, SessionIssuer } from '@spinajs/authn';
import type { AuthnFacts, IdentityRef, Principal } from '@spinajs/authn';
import { EnrolledMfaPolicy, FakeIdentityStore, FakeImpersonationGuard, FakeMfaStep, FakeStrategy, MemoryPasswordCredentialStore, RecordingEventListener, RecordingPrincipalFactory, RecordingThrottle, fakeHash } from '@spinajs/authn-testing';

import * as barrel from '../../src/index.js';
import * as v3 from '../../src/v3/index.js';
import { AuthnIdentityArg, AuthnSessionArg, AuthnSessionDataArg, AuthnSessionIdArg } from '../../src/args/authn.js';
import { AuthnPolicyProbeController } from '../support/AuthnPolicyProbeController.js';
import { bind, startHttpApp } from './app.js';
import type { HttpApp, HttpCall } from './app.js';

const { Authenticated, FreshAuth, FreshMfa, FreshMfaIfEnrolled, MfaSatisfied, NotLoggedPolicy, NoTokenAuthPolicy, NoImpersonationPolicy, PendingMfaEnrolment } = v3;

const ALICE_PASSWORD = 'Alice-Pass-1234';
const BOB_PASSWORD = 'Bob-Pass-2345x';

/** The fakes of the suite; one set for its one app. */
function suiteFakes() {
  const identities = new FakeIdentityStore();
  const passwords = new MemoryPasswordCredentialStore();
  const step = new FakeMfaStep({ name: 'totp' });
  const tokens = new Map<string, IdentityRef>();
  return {
    identities,
    passwords,
    step,
    tokens,
    throttle: new RecordingThrottle(),
    events: new RecordingEventListener(),
    mfaPolicy: new EnrolledMfaPolicy([step]),
    passwordStrategy: FakeStrategy.password({ identities, passwords, name: 'local' }),
    tokenStrategy: FakeStrategy.bearer({ tokens, name: 'token' }),
  };
}

const startPolicyApp = (s: ReturnType<typeof suiteFakes>): Promise<HttpApp> =>
  startHttpApp({
    controllers: [AuthnPolicyProbeController],
    authn: {
      strategies: [
        { name: 'local', service: 'PolicySuitePasswordStrategy' },
        { name: 'token', service: 'PolicySuiteTokenStrategy' },
      ],
      throttle: { service: 'PolicySuiteThrottle' },
      mfa: { policy: { service: 'PolicySuiteMfaPolicy' }, steps: [{ name: 'totp', service: 'FakeMfaStep' }] },
      freshAuth: { maxAgeSeconds: 300 },
    },
    register: (c: IContainer) => {
      bind(c, IdentityStore, 'PolicySuiteIdentityStore', s.identities);
      bind(c, PasswordCredentialStore, 'PolicySuitePasswordStore', s.passwords);
      bind(c, PrincipalFactory, 'PolicySuitePrincipalFactory', new RecordingPrincipalFactory());
      bind(c, ImpersonationGuard, 'PolicySuiteImpersonationGuard', new FakeImpersonationGuard());
      bind(c, AuthnThrottle, 'PolicySuiteThrottle', s.throttle);
      bind(c, AuthenticationStrategy, 'PolicySuitePasswordStrategy', s.passwordStrategy);
      bind(c, AuthenticationStrategy, 'PolicySuiteTokenStrategy', s.tokenStrategy);
      bind(c, MfaPolicy, 'PolicySuiteMfaPolicy', s.mfaPolicy);
      bind(c, MfaStep, 'FakeMfaStep', s.step);
      bind(c, AuthnEventListener, 'PolicySuiteEventSink', s.events);
    },
  });

const FACTS = (over: Partial<AuthnFacts> = {}): AuthnFacts => ({ method: 'password', strategy: 'local', assurance: 'aal1', mfa: [], authenticatedAt: new Date(), ...over });
const secondsAgo = (s: number) => new Date(Date.now() - s * 1000);

type Kind = 'none' | 'pending' | 'session' | 'impersonation' | 'token' | 'agent' | 'key';
const KINDS: readonly Kind[] = ['none', 'pending', 'session', 'impersonation', 'token', 'agent', 'key'];

const route = { Method: 'probe' } as unknown as IRoute;
const controller = {} as IController;

/** 'pass', or '<status> <error code>' of the refusal. */
async function outcome(run: Promise<void>): Promise<string> {
  try {
    await run;
    return 'pass';
  } catch (e) {
    const error = (e as { error?: unknown }).error;
    const code = typeof error === 'string' ? error : (error as { code?: string } | undefined)?.code;
    if (e instanceof Forbidden) return `403 ${code}`;
    if (e instanceof AuthenticationFailed) return `401 ${code}`;
    throw e;
  }
}

describe('3.0 authn policies and route args', function () {
  this.timeout(60000);

  const s = suiteFakes();
  let app: HttpApp;
  let issuer: SessionIssuer;
  let alice: IdentityRef;
  let bob: IdentityRef;

  /** A request as AuthnMiddleware leaves it, for each principal kind; session kinds hold a real issued session of alice. */
  async function requestOf(kind: Kind, o: { facts?: Partial<AuthnFacts>; body?: unknown } = {}): Promise<Request> {
    const storage: Record<string, unknown> = { AuthnPrincipal: null, AuthnSession: null, ClientIp: '203.0.113.7' };
    const perRequest = (type: string, id: string, authn: Partial<AuthnFacts>, extra: Partial<Principal> = {}): Principal => ({ type, id, authenticated: true, source: 'token', attributes: {}, authn: { ...FACTS(), ...authn }, ...extra });
    if (kind === 'pending' || kind === 'session' || kind === 'impersonation') {
      const facts = FACTS({ ...(kind === 'impersonation' ? { impersonator: bob } : {}), ...o.facts });
      const h = await issuer.issue(alice, facts, kind === 'pending' ? { pending: { steps: ['totp'] } } : undefined);
      if (kind === 'impersonation') await issuer.set(h, IMPERSONATION_BLOCK, { startedAt: new Date().toISOString() });
      const restored = (await issuer.restore(h.id))!;
      storage.AuthnSession = restored;
      if (kind !== 'pending') storage.AuthnPrincipal = { type: alice.type, id: alice.id, authenticated: true, source: 'session', attributes: {}, authn: restored.facts } satisfies Principal;
    }
    if (kind === 'token') storage.AuthnPrincipal = perRequest(alice.type, alice.id, { method: 'token', strategy: 'token', ...o.facts });
    if (kind === 'agent') {
      const owner = perRequest(alice.type, alice.id, { method: 'token', strategy: 'token' });
      storage.AuthnPrincipal = perRequest('agent', 'agent-1', { method: 'token', strategy: 'token', ...o.facts }, { onBehalfOf: owner, delegation: 'inherit', ceiling: { reason: 'out_of_scope' } });
    }
    if (kind === 'key') storage.AuthnPrincipal = perRequest(alice.type, alice.id, { method: 'jws', strategy: 'keys', ...o.facts });
    return { storage, body: o.body, headers: { 'user-agent': 'policy-suite' } } as unknown as Request;
  }

  async function run(policy: BasePolicy, req: Request): Promise<string> {
    expect(policy.isEnabled(route, controller)).to.eq(true);
    return outcome(policy.execute(req, route, controller));
  }

  const resolve = <T>(type: Class<T>, options?: unknown[]): T => app.container.resolve(type, options) as T;

  before(async () => {
    app = await startPolicyApp(s);
    issuer = await app.container.resolve(SessionIssuer);
  });

  beforeEach(async () => {
    alice = s.identities.add({ login: `alice-${randomUUID()}`, email: `alice-${randomUUID()}@example.test` });
    bob = s.identities.add({ login: `bob-${randomUUID()}`, email: `bob-${randomUUID()}@example.test` });
    await s.passwords.set(alice, fakeHash(ALICE_PASSWORD));
    await s.passwords.set(bob, fakeHash(BOB_PASSWORD));
    s.throttle.attempts.length = 0;
    s.throttle.succeeds.length = 0;
    s.passwordStrategy.verifyCalls.length = 0;
  });

  after(() => app?.dispose());

  describe('policies over each principal kind', () => {
    const MATRIX: Record<string, Record<Kind, string>> = {
      Authenticated: { none: '401 unauthenticated', pending: '401 unauthenticated', session: 'pass', impersonation: 'pass', token: 'pass', agent: 'pass', key: 'pass' },
      NoSession: { none: 'pass', pending: '403 session_exists', session: '403 session_exists', impersonation: '403 session_exists', token: 'pass', agent: 'pass', key: 'pass' },
      NotLoggedPolicy: { none: 'pass', pending: 'pass', session: '403 already_authenticated', impersonation: '403 already_authenticated', token: '403 already_authenticated', agent: '403 already_authenticated', key: '403 already_authenticated' },
      NoTokenAuthPolicy: { none: 'pass', pending: 'pass', session: 'pass', impersonation: 'pass', token: '403 session_required', agent: '403 session_required', key: '403 session_required' },
      NoImpersonationPolicy: { none: 'pass', pending: 'pass', session: 'pass', impersonation: '403 impersonating', token: 'pass', agent: 'pass', key: 'pass' },
      // Fresh facts: only the session principal passes.
      FreshAuth: { none: '401 unauthenticated', pending: '401 unauthenticated', session: 'pass', impersonation: '403 impersonating', token: '403 session_required', agent: '403 session_required', key: '403 session_required' },
      FreshMfaIfEnrolled: { none: '401 unauthenticated', pending: '401 unauthenticated', session: '403 fresh_mfa_required', impersonation: '403 impersonating', token: '403 session_required', agent: '403 session_required', key: '403 session_required' },
      // alice is enrolled in totp and every session kind is aal1; EnrolledMfaPolicy requires steps for password logins only.
      MfaSatisfied: { none: '401 unauthenticated', pending: '401 unauthenticated', session: '403 mfa_required', impersonation: '403 mfa_required', token: 'pass', agent: 'pass', key: 'pass' },
    };
    const POLICIES: Record<string, Class<BasePolicy>> = { Authenticated, NoSession: barrel.NoSession, NotLoggedPolicy, NoTokenAuthPolicy, NoImpersonationPolicy, FreshAuth, FreshMfaIfEnrolled, MfaSatisfied };

    for (const [name, row] of Object.entries(MATRIX)) {
      it(`${name}: ${KINDS.map((k) => `${k} ${row[k]}`).join(', ')}`, async () => {
        s.step.enrol(alice);
        const got: Record<string, string> = {};
        for (const kind of KINDS) got[kind] = await run(await resolve(POLICIES[name]), await requestOf(kind));
        expect(got).to.deep.eq(row);
      });
    }

    it('a refusal carries a stable error code and a message', async () => {
      try {
        await resolve(Authenticated).execute(await requestOf('none'), route, controller);
        expect.fail('passed');
      } catch (e) {
        expect(e).to.be.instanceOf(AuthenticationFailed);
        expect((e as { error: string }).error).to.eq('unauthenticated');
        expect((e as Error).message).to.be.a('string').and.not.eq('');
      }
    });
  });

  describe('MfaSatisfied (D2: no step required, or aal2)', () => {
    it('an aal2 session passes although a step is required', async () => {
      s.step.enrol(alice);
      expect(await run(await resolve(MfaSatisfied), await requestOf('session', { facts: { assurance: 'aal2', mfa: ['totp'] } }))).to.eq('pass');
    });

    it('an aal1 session passes when MfaPolicy requires no step', async () => {
      expect(await run(await resolve(MfaSatisfied), await requestOf('session'))).to.eq('pass');
    });

    it('asks the MfaPolicy named by authn.mfa.policy.service with the principal and its method and strategy', async () => {
      s.step.enrol(alice);
      const policy = s.mfaPolicy;
      const calls: unknown[] = [];
      const original = policy.required.bind(policy);
      policy.required = async (id, facts) => {
        calls.push({ id, facts });
        return original(id, facts);
      };
      try {
        await run(await resolve(MfaSatisfied), await requestOf('key'));
      } finally {
        policy.required = original;
      }
      expect(calls).to.have.length(1);
      expect(calls[0]).to.deep.include({ id: { type: 'user', id: alice.id } });
      expect((calls[0] as { facts: object }).facts).to.include({ method: 'jws', strategy: 'keys' });
    });

    it('an aal1 session of an identity with an unlisted or mismatched enrolled step answers 403 mfa_required; another policy error still fails the request', async () => {
      const policy = s.mfaPolicy;
      const original = policy.required.bind(policy);
      try {
        policy.required = async () => {
          throw new MfaStepNotListed(['totp']);
        };
        expect(await run(await resolve(MfaSatisfied), await requestOf('session'))).to.eq('403 mfa_required');
        policy.required = async () => {
          throw new MfaEnrolmentMismatch(['totp']);
        };
        expect(await run(await resolve(MfaSatisfied), await requestOf('session'))).to.eq('403 mfa_required');
        policy.required = async () => {
          throw new RangeError('mfa store down');
        };
        expect(await run(await resolve(MfaSatisfied), await requestOf('session')).catch((e: Error) => `throws ${e.constructor.name}`)).to.eq('throws RangeError');
      } finally {
        policy.required = original;
      }
    });
  });

  describe('PendingMfaEnrolment', () => {
    /** Runs the policy over a pending session of alice, with the MfaPolicy's totp step and its `required` answering. */
    async function enrolment(required: () => Promise<readonly string[]>, calls: unknown[] = []): Promise<string> {
      const mfa = s.mfaPolicy;
      const original = mfa.required.bind(mfa);
      mfa.required = async (id, facts) => {
        calls.push({ id, facts });
        return required();
      };
      try {
        return await run(await resolve(PendingMfaEnrolment), await requestOf('pending'));
      } finally {
        mfa.required = original;
      }
    }

    it('a pending session of an identity the MfaPolicy refuses over its stored enrolments is refused 403 enrolment_closed', async () => {
      expect(
        await enrolment(async () => {
          throw new MfaStepNotListed(['totp']);
        }),
      ).to.eq('403 enrolment_closed');
      expect(
        await enrolment(async () => {
          throw new MfaEnrolmentMismatch(['totp']);
        }),
      ).to.eq('403 enrolment_closed');
    });

    it('a pending session of a forced, never-enrolled identity passes; the policy gets the identity, method and strategy', async () => {
      const calls: unknown[] = [];
      expect(await enrolment(async () => ['totp'], calls)).to.eq('pass');
      expect(calls).to.have.length(1);
      expect(calls[0]).to.deep.include({ id: { type: 'user', id: alice.id } });
      expect((calls[0] as { facts: object }).facts).to.include({ method: 'password', strategy: 'local' });
    });

    it('another MfaPolicy error fails the request instead of passing it', async () => {
      const res = await enrolment(async () => {
        throw new RangeError('mfa store down');
      }).catch((e: Error) => `throws ${e.constructor.name}`);
      expect(res).to.eq('throws RangeError');
    });

    it('a pending session of an identity enrolled in a listed step is refused before the MfaPolicy is asked', async () => {
      s.step.enrol(alice);
      const calls: unknown[] = [];
      expect(await enrolment(async () => [], calls)).to.eq('403 enrolment_closed');
      expect(calls).to.have.length(0);
    });
  });

  describe('FreshMfa', () => {
    const mfa = (age: number, over: Partial<AuthnFacts> = {}) => ({ facts: { assurance: 'aal2' as const, mfa: ['totp'], authenticatedAt: secondsAgo(4000), mfaAt: secondsAgo(age), ...over } });

    it('passes a second factor within the age and refuses an older one with 403 fresh_mfa_required', async () => {
      expect(await run(resolve(FreshMfa), await requestOf('session', mfa(290)))).to.eq('pass');
      expect(await run(resolve(FreshMfa), await requestOf('session', mfa(310)))).to.eq('403 fresh_mfa_required');
      expect(await run(resolve(FreshMfa, [600]), await requestOf('session', mfa(310)))).to.eq('pass');
      expect(await run(resolve(FreshMfa, [60]), await requestOf('session', mfa(100)))).to.eq('403 fresh_mfa_required');
    });

    it('refuses a session without mfaAt, also one at aal2 that has just logged in', async () => {
      expect(await run(resolve(FreshMfa), await requestOf('session', { facts: { assurance: 'aal2', mfa: ['totp'], authenticatedAt: new Date() } }))).to.eq('403 fresh_mfa_required');
      expect(await run(resolve(FreshMfa), await requestOf('session'))).to.eq('403 fresh_mfa_required');
    });

    it('refuses an impersonation, a per-request principal and an anonymous caller', async () => {
      expect(await run(resolve(FreshMfa), await requestOf('impersonation', mfa(1)))).to.eq('403 impersonating');
      expect(await run(resolve(FreshMfa), await requestOf('token'))).to.eq('403 session_required');
      expect(await run(resolve(FreshMfa), await requestOf('none'))).to.eq('401 unauthenticated');
    });

    it('a maxAgeSeconds that is not a positive integer fails when the route is built', () => {
      for (const bad of [0, 1.5, Number.NaN]) expect(() => new FreshMfa(bad), String(bad)).to.throw(/maxAgeSeconds/);
    });
  });

  describe('FreshMfaIfEnrolled', () => {
    const withMfa = (age: number) => ({ facts: { assurance: 'aal2' as const, mfa: ['totp'], mfaAt: secondsAgo(age) } });

    it('an identity enrolled in no step passes, whatever the age of its login', async () => {
      expect(await run(resolve(FreshMfaIfEnrolled), await requestOf('session', { facts: { authenticatedAt: secondsAgo(4000) } }))).to.eq('pass');
    });

    it('an enrolled identity passes with a second factor within authn.freshAuth.maxAgeSeconds, with requireMfa off', async () => {
      s.step.enrol(alice);
      expect(await run(resolve(FreshMfaIfEnrolled), await requestOf('session', withMfa(290)))).to.eq('pass');
      expect(await run(resolve(FreshMfaIfEnrolled), await requestOf('session', withMfa(310)))).to.eq('403 fresh_mfa_required');
      expect(await run(resolve(FreshMfaIfEnrolled), await requestOf('session'))).to.eq('403 fresh_mfa_required');
    });

    it('passes when no step is configured', async () => {
      s.step.enrol(alice);
      const policy = s.mfaPolicy;
      const original = policy.steps.bind(policy);
      policy.steps = async () => new Map();
      try {
        expect(await run(resolve(FreshMfaIfEnrolled), await requestOf('session'))).to.eq('pass');
      } finally {
        policy.steps = original;
      }
    });

    it('refuses when FreshAuthCheck cannot be built', async () => {
      const bare = new Container();
      const error = await run(await bare.resolve(FreshMfaIfEnrolled), await requestOf('session')).then(
        (answer) => answer,
        (e: unknown) => e,
      );
      expect(error).to.be.instanceOf(Error);
    });
  });

  describe('FreshAuth', () => {
    const reauthAttempts = () => s.throttle.attempts.filter((a) => a.flow === 'reauth');

    it('a session within authn.freshAuth.maxAgeSeconds passes without re-authentication', async () => {
      expect(await run(resolve(FreshAuth), await requestOf('session', { facts: { authenticatedAt: secondsAgo(290) } }))).to.eq('pass');
      expect(reauthAttempts()).to.have.length(0);
    });

    it('assertFreshAuth, which a handler calls itself, answers null for a fresh session and 401 without a principal', async () => {
      expect(await barrel.assertFreshAuth(app.container, await requestOf('session'))).to.eq(null);
      expect(await outcome(barrel.assertFreshAuth(app.container, await requestOf('none')).then(() => undefined))).to.eq('401 unauthenticated');
    });

    it('a stale session without a password is refused 403 fresh_auth_required', async () => {
      expect(await run(resolve(FreshAuth), await requestOf('session', { facts: { authenticatedAt: secondsAgo(310) } }))).to.eq('403 fresh_auth_required');
      expect(reauthAttempts()).to.have.length(0);
    });

    it('a stale session passes with the right reauthPassword, through the reauth throttle, and its facts stay', async () => {
      const req = await requestOf('session', { facts: { authenticatedAt: secondsAgo(400) }, body: { reauthPassword: ALICE_PASSWORD } });
      const before = (req.storage.AuthnSession as { facts: AuthnFacts }).facts.authenticatedAt.getTime();
      expect(await run(resolve(FreshAuth), req)).to.eq('pass');
      expect(reauthAttempts()).to.have.length(1);
      expect(reauthAttempts()[0].ctx).to.include({ purpose: 'reauth', ip: '203.0.113.7', userAgent: 'policy-suite' });
      expect(s.throttle.succeeds.map((x) => x.flow)).to.deep.eq(['reauth']);
      const id = (req.storage.AuthnSession as { handle: { id: string } }).handle.id;
      expect((await issuer.restore(id))!.facts.authenticatedAt.getTime(), 'a re-authentication changes no session facts').to.eq(before);
    });

    it('a wrong reauthPassword answers like a failed login (401 E_AUTH_FAILED) and counts in the reauth throttle', async () => {
      const req = await requestOf('session', { facts: { authenticatedAt: secondsAgo(400) }, body: { reauthPassword: 'wrong-password-1' } });
      expect(await run(resolve(FreshAuth), req)).to.eq('401 E_AUTH_FAILED');
      expect(reauthAttempts()).to.have.length(1);
      expect(s.throttle.succeeds).to.have.length(0);
    });

    it("another account's password never counts as fresh auth", async () => {
      const req = await requestOf('session', { facts: { authenticatedAt: secondsAgo(400) }, body: { reauthPassword: BOB_PASSWORD } });
      expect(await run(resolve(FreshAuth), req)).to.eq('401 E_AUTH_FAILED');
    });

    it('a throttled re-authentication answers the same 401 and carries no retry information', async () => {
      s.throttle.refuse(30);
      try {
        await resolve(FreshAuth).execute(await requestOf('session', { facts: { authenticatedAt: secondsAgo(400) }, body: { reauthPassword: ALICE_PASSWORD } }), route, controller);
        expect.fail('passed');
      } catch (e) {
        expect(e).to.be.instanceOf(AuthenticationFailed);
        expect((e as { error: unknown }).error).to.deep.eq({ code: 'E_AUTH_FAILED', message: 'login or password incorrect' });
        expect(JSON.stringify({ ...(e as object) })).to.not.match(/retry/i);
      }
      expect(s.passwordStrategy.verifyCalls, 'a throttled attempt verifies nothing').to.have.length(0);
    });

    it('an impersonation session is never fresh, even with a password, and verifies nothing', async () => {
      const req = await requestOf('impersonation', { body: { reauthPassword: ALICE_PASSWORD } });
      expect(await run(resolve(FreshAuth), req)).to.eq('403 impersonating');
      expect(reauthAttempts()).to.have.length(0);
    });

    for (const kind of ['token', 'agent', 'key'] as const) {
      it(`a per-request ${kind} principal is refused even with a password`, async () => {
        expect(await run(resolve(FreshAuth), await requestOf(kind, { body: { reauthPassword: ALICE_PASSWORD } }))).to.eq('403 session_required');
        expect(reauthAttempts()).to.have.length(0);
      });
    }

    it('@Policy(FreshAuth, 600): the constructor argument replaces the configured age', async () => {
      const p600 = resolve(FreshAuth, [600]);
      expect(p600.maxAgeSeconds).to.eq(600);
      expect(await run(p600, await requestOf('session', { facts: { authenticatedAt: secondsAgo(400) } }))).to.eq('pass');
      expect(await run(resolve(FreshAuth), await requestOf('session', { facts: { authenticatedAt: secondsAgo(400) } }))).to.eq('403 fresh_auth_required');
    });

    it('each resolve is a new instance, so two routes keep their own maxAgeSeconds', () => {
      const a = resolve(FreshAuth, [600]);
      const b = resolve(FreshAuth);
      expect(a).to.not.eq(b);
      expect([a.maxAgeSeconds, b.maxAgeSeconds]).to.deep.eq([600, undefined]);
    });

    describe('a maxAgeSeconds stricter than the configured one', () => {
      // 100 s old: fresh under the configured 300 s, stale under 60 s.
      const request = (body?: unknown) => requestOf('session', { facts: { authenticatedAt: secondsAgo(100) }, body });

      it('refuses without a password', async () => {
        expect(await run(resolve(FreshAuth, [60]), await request())).to.eq('403 fresh_auth_required');
      });

      it('verifies the password: a wrong one fails', async () => {
        expect(await run(resolve(FreshAuth, [60]), await request({ reauthPassword: 'wrong-password-1' }))).to.eq('401 E_AUTH_FAILED');
        expect(reauthAttempts()).to.have.length(1);
      });

      it('verifies the password: the right one passes', async () => {
        expect(await run(resolve(FreshAuth, [60]), await request({ reauthPassword: ALICE_PASSWORD }))).to.eq('pass');
        expect(reauthAttempts()).to.have.length(1);
      });

      it("another account's password fails, counted once in the reauth flow", async () => {
        expect(await run(resolve(FreshAuth, [60]), await request({ reauthPassword: BOB_PASSWORD }))).to.eq('401 E_AUTH_FAILED');
        expect(reauthAttempts()).to.have.length(1);
        expect(s.throttle.succeeds).to.have.length(0);
      });

      it('a throttled re-authentication fails and verifies nothing', async () => {
        s.throttle.refuse(30);
        expect(await run(resolve(FreshAuth, [60]), await request({ reauthPassword: ALICE_PASSWORD }))).to.eq('401 E_AUTH_FAILED');
        expect(s.passwordStrategy.verifyCalls).to.have.length(0);
      });

      it('the right password of a banned identity fails, refused for the ban', async () => {
        const req = await request({ reauthPassword: ALICE_PASSWORD });
        s.identities.setStatus(alice, { banned: true });
        expect(await run(resolve(FreshAuth, [60]), req)).to.eq('401 E_AUTH_FAILED');
        expect(s.throttle.succeeds).to.have.length(0);
        expect(reauthAttempts(), 'the attempt reached core').to.have.length(1);
        const refused = s.events.ofType('reauth').filter((e) => e.identity?.id === alice.id);
        expect(refused.map((e) => [e.outcome, e.reason])).to.deep.eq([['failure', 'banned']]);
      });
    });

    describe('authn.freshAuth.requireMfa', () => {
      const setRequireMfa = (on: boolean) => app.config.set('authn.freshAuth.requireMfa', on);
      beforeEach(() => {
        setRequireMfa(true);
        s.step.enrol(alice);
      });
      afterEach(() => setRequireMfa(false));

      it('an enrolled identity needs a recent second factor: 403 fresh_mfa_required, before any password is verified', async () => {
        const verified = s.passwordStrategy.verifyCalls.length;
        expect(await run(resolve(FreshAuth), await requestOf('session'))).to.eq('403 fresh_mfa_required');
        expect(await run(resolve(FreshAuth), await requestOf('session', { facts: { authenticatedAt: secondsAgo(400) }, body: { reauthPassword: ALICE_PASSWORD } }))).to.eq('403 fresh_mfa_required');
        expect(s.passwordStrategy.verifyCalls).to.have.length(verified);
        expect(await run(resolve(FreshAuth), await requestOf('session', { facts: { mfaAt: secondsAgo(200) } }))).to.eq('pass');
        expect(await run(resolve(FreshAuth), await requestOf('session', { facts: { mfaAt: secondsAgo(200), authenticatedAt: secondsAgo(400) } }))).to.eq('403 fresh_auth_required');
      });

      it('the age of the route counts for both', async () => {
        expect(await run(resolve(FreshAuth, [100]), await requestOf('session', { facts: { mfaAt: secondsAgo(200) } }))).to.eq('403 fresh_mfa_required');
        expect(await run(resolve(FreshAuth, [600]), await requestOf('session', { facts: { mfaAt: secondsAgo(400), authenticatedAt: secondsAgo(400) } }))).to.eq('pass');
      });

      it('a route age above the configured one takes the right password of a stale login while the second factor is within it', async () => {
        const facts = { mfaAt: secondsAgo(400), authenticatedAt: secondsAgo(700) };
        expect(await run(resolve(FreshAuth, [600]), await requestOf('session', { facts, body: { reauthPassword: ALICE_PASSWORD } }))).to.eq('pass');
        expect(await run(resolve(FreshAuth, [600]), await requestOf('session', { facts, body: { reauthPassword: BOB_PASSWORD } }))).to.eq('401 E_AUTH_FAILED');
      });

      it('an identity enrolled in no step keeps the password rule', async () => {
        await s.step.disable(alice);
        expect(await run(resolve(FreshAuth), await requestOf('session'))).to.eq('pass');
        expect(await run(resolve(FreshAuth), await requestOf('session', { facts: { authenticatedAt: secondsAgo(400) } }))).to.eq('403 fresh_auth_required');
      });
    });

    it('undefined maxAgeSeconds means authn.freshAuth.maxAgeSeconds (300 here)', async () => {
      expect(await run(resolve(FreshAuth), await requestOf('session', { facts: { authenticatedAt: secondsAgo(295) } }))).to.eq('pass');
      expect(await run(resolve(FreshAuth), await requestOf('session', { facts: { authenticatedAt: secondsAgo(305) } }))).to.eq('403 fresh_auth_required');
    });

    it('a maxAgeSeconds that is not a positive integer fails when the route is built', () => {
      for (const bad of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) expect(() => new FreshAuth(bad), String(bad)).to.throw(/maxAgeSeconds/);
    });

    it('a password over the 1024 character cap fails without reaching a strategy', async () => {
      const req = await requestOf('session', { facts: { authenticatedAt: secondsAgo(400) }, body: { reauthPassword: 'x'.repeat(1025) } });
      expect(await run(resolve(FreshAuth), req)).to.eq('401 E_AUTH_FAILED');
      expect(s.passwordStrategy.verifyCalls).to.have.length(0);
      const failed = s.events.ofType('reauth').filter((e) => e.identity?.id === alice.id);
      expect(failed.map((e) => [e.outcome, e.reason])).to.deep.eq([['failure', 'password_too_long']]);
      expect(failed[0].session).to.eq((req.storage.AuthnSession as { facts: AuthnFacts }).facts.sessionHandle);
      expect(JSON.stringify(failed)).to.not.contain('xxxxxxxx');
    });

    it('a reauthPassword that is not a non-empty string counts as none', async () => {
      for (const reauthPassword of ['', 42, ['x'], { p: 'x' }, null]) {
        expect(await run(resolve(FreshAuth), await requestOf('session', { facts: { authenticatedAt: secondsAgo(400) }, body: { reauthPassword } })), JSON.stringify(reauthPassword)).to.eq('403 fresh_auth_required');
      }
      expect(reauthAttempts()).to.have.length(0);
    });

    it('an identity without an email (the login IdentityStore gives) cannot re-authenticate inline', async () => {
      const carol = s.identities.add({ login: `carol-${randomUUID()}` });
      await s.passwords.set(carol, fakeHash('Carol-Pass-3456'));
      const h = await issuer.issue(carol, FACTS({ authenticatedAt: secondsAgo(400) }));
      const restored = (await issuer.restore(h.id))!;
      const req = { storage: { AuthnSession: restored, AuthnPrincipal: { type: 'user', id: carol.id, authenticated: true, source: 'session', attributes: {}, authn: restored.facts } }, body: { reauthPassword: 'Carol-Pass-3456' }, headers: {} } as unknown as Request;
      expect(await run(resolve(FreshAuth), req)).to.eq('401 E_AUTH_FAILED');
      const failed = s.events.ofType('reauth').filter((e) => e.identity?.id === carol.id);
      expect(failed.map((e) => [e.outcome, e.reason]), 'audited, so the missing login leaves a trace').to.deep.eq([['failure', 'no_login']]);
      expect(JSON.stringify(failed)).to.not.contain('Carol-Pass-3456');
    });

    it('takes reauthPassword out of the body, so the route never sees the password', async () => {
      for (const age of [400, 290]) {
        const req = await requestOf('session', { facts: { authenticatedAt: secondsAgo(age) }, body: { reauthPassword: ALICE_PASSWORD, note: 'kept' } });
        expect(await run(resolve(FreshAuth), req)).to.eq('pass');
        expect(req.body, `${age} s`).to.deep.eq({ note: 'kept' });
      }
      const wrong = await requestOf('session', { facts: { authenticatedAt: secondsAgo(400) }, body: { reauthPassword: 'wrong-password-1' } });
      expect(await run(resolve(FreshAuth), wrong)).to.eq('401 E_AUTH_FAILED');
      expect(wrong.body).to.deep.eq({});
    });

    it('drops the raw body bytes too when they held reauthPassword; a body without the field keeps them', async () => {
      const raw = Buffer.from(JSON.stringify({ reauthPassword: ALICE_PASSWORD, note: 'kept' }));
      const req = await requestOf('session', { facts: { authenticatedAt: secondsAgo(400) }, body: { reauthPassword: ALICE_PASSWORD, note: 'kept' } });
      (req as unknown as { rawBody?: Buffer }).rawBody = raw;
      expect(await run(resolve(FreshAuth), req)).to.eq('pass');
      expect((req as unknown as { rawBody?: Buffer }).rawBody).to.eq(undefined);
      const other = await requestOf('session', { facts: { authenticatedAt: secondsAgo(290) }, body: { note: 'kept' } });
      const otherRaw = Buffer.from('{"note":"kept"}');
      (other as unknown as { rawBody?: Buffer }).rawBody = otherRaw;
      expect(await run(resolve(FreshAuth), other)).to.eq('pass');
      expect((other as unknown as { rawBody?: Buffer }).rawBody).to.eq(otherRaw);
    });
  });

  describe('route args', () => {
    const extract = async (arg: { extract: (...a: never[]) => Promise<{ Args: unknown }> }, req: Request, options: unknown = undefined) => {
      const param = { Name: 'x', Options: options } as unknown as IRouteParameter;
      return (await (arg.extract as (...a: unknown[]) => Promise<{ Args: unknown }>)({ Payload: {} }, [], param, req, {})).Args;
    };

    it('@Identity(): the principal type, id and facts; null without a principal (pending included)', async () => {
      const session = await requestOf('session');
      expect(await extract(new AuthnIdentityArg(), session)).to.deep.eq({ identity: { type: 'user', id: alice.id }, facts: (session.storage.AuthnPrincipal as Principal).authn });
      expect(await extract(new AuthnIdentityArg(), await requestOf('agent')), "an agent's own id, not onBehalfOf").to.deep.include({ identity: { type: 'agent', id: 'agent-1' } });
      expect(await extract(new AuthnIdentityArg(), await requestOf('pending'))).to.eq(null);
      expect(await extract(new AuthnIdentityArg(), await requestOf('none'))).to.eq(null);
      const unauthenticated = await requestOf('session');
      unauthenticated.storage.AuthnPrincipal = { ...(unauthenticated.storage.AuthnPrincipal as Principal), authenticated: false } as Principal;
      expect(await extract(new AuthnIdentityArg(), unauthenticated), 'as Authenticated: only authenticated === true counts').to.eq(null);
    });

    it('@AuthnSession(): the handle, pending included; null without a session', async () => {
      const pending = await requestOf('pending');
      expect(await extract(new AuthnSessionArg(), pending)).to.deep.eq((pending.storage.AuthnSession as { handle: unknown }).handle);
      expect(((await extract(new AuthnSessionArg(), pending)) as { state: string }).state).to.eq('pending');
      expect(await extract(new AuthnSessionArg(), await requestOf('token'))).to.eq(null);
    });

    it('@SessionId(): the raw id of the restored session, pending included; null without one', async () => {
      const pending = await requestOf('pending');
      expect(await extract(new AuthnSessionIdArg(), pending)).to.eq((pending.storage.AuthnSession as { handle: { id: string } }).handle.id);
      expect(await extract(new AuthnSessionIdArg(), await requestOf('none'))).to.eq(null);
    });

    it('@FromSession(key): the session data value, pending included; undefined without a session or key', async () => {
      const pending = await requestOf('pending');
      const handle = pending.storage.AuthnSession!.handle;
      await issuer.set(handle, 'cart', { items: 2 });
      pending.storage.AuthnSession = await issuer.restore(handle.id);
      expect(await extract(new AuthnSessionDataArg(), pending, { key: 'cart' })).to.deep.eq({ items: 2 });
      expect(await extract(new AuthnSessionDataArg(), pending, { key: 'other' })).to.eq(undefined);
      expect(await extract(new AuthnSessionDataArg(), await requestOf('none'), { key: 'cart' })).to.eq(undefined);
    });

    it('FromSession needs a non-empty key', () => {
      expect(() => v3.FromSession('')).to.throw(/key/);
      expect(() => v3.FromSession(42 as unknown as string)).to.throw(/key/);
    });
  });

  describe('over HTTP (AuthnMiddleware, real cookies)', () => {
    const PROBE = '/authn-policy-probe';
    const get = (path: string, headers: HttpCall['headers'] = {}) => app.send(`${PROBE}/${path}`, { headers });
    const post = (path: string, headers: HttpCall['headers'], body: object = {}) => app.send(`${PROBE}/${path}`, { method: 'POST', headers: { Origin: app.origin, ...headers }, body });
    const session = async (facts: Partial<AuthnFacts> = {}, pending = false) => issuer.issue(alice, FACTS(facts), pending ? { pending: { steps: ['totp'] } } : undefined);

    it('Authenticated: 200 with a session, 401 { error: unauthenticated } without one or with a pending one', async () => {
      expect((await get('authenticated', { Cookie: app.cookie((await session()).id) })).status).to.eq(200);
      const none = await get('authenticated');
      expect(none.status).to.eq(401);
      expect(none.body).to.have.property('error', 'unauthenticated');
      expect((await get('authenticated', { Cookie: app.cookie((await session({}, true)).id) })).status).to.eq(401);
    });

    it('an application route sets the session cookie with authnSessionCookie and clears it with authnClearedSessionCookie', async () => {
      const h = await session();
      const set = barrel.authnSessionCookie(app.config, h);
      expect([set.Name, set.Value, set.Options?.maxAge]).to.deep.eq(['ssid', h.id, undefined]);
      const cleared = barrel.authnClearedSessionCookie(app.config);
      expect([cleared.Name, cleared.Value, cleared.Options?.maxAge]).to.deep.eq(['ssid', '', 0]);
    });

    it('FreshAuth: a stale session with the right reauthPassword passes; a wrong or throttled one is 401 A02 with no Retry-After', async () => {
      const h = await session({ authenticatedAt: secondsAgo(400) });
      expect((await post('fresh', { Cookie: app.cookie(h.id) })).status).to.eq(403);
      expect((await post('fresh', { Cookie: app.cookie(h.id) }, { reauthPassword: ALICE_PASSWORD })).status).to.eq(200);
      const wrong = await post('fresh', { Cookie: app.cookie(h.id) }, { reauthPassword: 'wrong-password-1' });
      expect(wrong.status).to.eq(401);
      expect(wrong.body).to.deep.include({ error: { code: 'E_AUTH_FAILED', message: 'login or password incorrect' } });
      expect(wrong.headers['retry-after']).to.eq(undefined);
      s.throttle.refuse(30);
      const throttled = await post('fresh', { Cookie: app.cookie(h.id) }, { reauthPassword: ALICE_PASSWORD });
      expect(throttled.status).to.eq(401);
      expect(throttled.body).to.deep.include({ error: { code: 'E_AUTH_FAILED', message: 'login or password incorrect' } });
      expect(throttled.headers['retry-after']).to.eq(undefined);
    });

    it('FreshAuth: the controller gets the body without reauthPassword', async () => {
      const h = await session({ authenticatedAt: secondsAgo(400) });
      const res = await post('fresh', { Cookie: app.cookie(h.id) }, { reauthPassword: ALICE_PASSWORD, note: 'kept' });
      expect(res.status).to.eq(200);
      expect(res.body, 'nor the raw bytes').to.deep.include({ bodyKeys: ['note'], rawBody: null });
    });

    it('@Policy(FreshAuth, 600) reaches the policy: 400 s old passes there and not on the default route', async () => {
      const h = await session({ authenticatedAt: secondsAgo(400) });
      expect((await post('fresh-600', { Cookie: app.cookie(h.id) })).status).to.eq(200);
      const dflt = await post('fresh', { Cookie: app.cookie(h.id) });
      expect(dflt.status).to.eq(403);
      expect(dflt.body).to.have.property('error', 'fresh_auth_required');
    });

    it('MfaSatisfied: aal1 with an enrolled step is 403 mfa_required, aal2 passes', async () => {
      s.step.enrol(alice);
      const aal1 = await get('mfa', { Cookie: app.cookie((await session()).id) });
      expect(aal1.status).to.eq(403);
      expect(aal1.body).to.have.property('error', 'mfa_required');
      expect((await get('mfa', { Cookie: app.cookie((await session({ assurance: 'aal2', mfa: ['totp'] })).id) })).status).to.eq(200);
    });

    it('FreshMfaIfEnrolled beside PendingMfaEnrolment: a caller hears the refusal of the group it belongs to', async () => {
      const answer = async (h: { id: string }) => {
        const res = await get('enrol', { Cookie: app.cookie(h.id) });
        return res.status === 200 ? 200 : `${res.status} ${String(getOwnPath(res.body, 'error'))}`;
      };
      expect(await answer(await session()), 'active, enrolled in nothing').to.eq(200);
      s.step.enrol(alice);
      expect(await answer(await session()), 'active, no recent second factor').to.eq('403 fresh_mfa_required');
      expect(await answer(await session({ assurance: 'aal2', mfa: ['totp'], mfaAt: new Date() })), 'active, recent second factor').to.eq(200);
      expect(await answer(await session({}, true)), 'pending, enrolled').to.eq('403 enrolment_closed');
    });

    it('NoTokenAuthPolicy refuses a token principal; NoImpersonationPolicy an impersonation; NoSession and NotLoggedPolicy a session', async () => {
      const token = `spt_${randomBytes(12).toString('base64url')}`;
      s.tokens.set(token, alice);
      const byToken = await get('no-token', { Authorization: `Bearer ${token}` });
      expect(byToken.status).to.eq(403);
      expect(byToken.body).to.have.property('error', 'session_required');
      expect((await get('no-token', { Cookie: app.cookie((await session()).id) })).status).to.eq(200);

      const imp = await issuer.issue(alice, FACTS({ impersonator: bob }));
      await issuer.set(imp, IMPERSONATION_BLOCK, { startedAt: new Date().toISOString() });
      const impersonating = await get('no-impersonation', { Cookie: app.cookie(imp.id) });
      expect(impersonating.status).to.eq(403);
      expect(impersonating.body).to.have.property('error', 'impersonating');

      const own = app.cookie((await session()).id);
      expect((await get('no-session', { Cookie: own })).status).to.eq(403);
      expect((await get('no-session')).status).to.eq(200);
      expect((await get('not-logged', { Cookie: own })).status).to.eq(403);
      expect((await get('not-logged', { Cookie: app.cookie((await session({}, true)).id) })).status, 'a pending session may start over').to.eq(200);
    });

    it('route args: a session, a pending session and no session', async () => {
      const h = await session();
      await issuer.set(h, 'cart', ['book']);
      const active = await get('args', { Cookie: app.cookie(h.id) });
      expect(active.status).to.eq(200);
      expect(active.body).to.deep.include({ session: { id: h.id, state: 'active' }, sessionId: h.id, cart: ['book'] });
      expect(active.body).to.deep.nested.include({ 'identity.identity': { type: 'user', id: alice.id }, 'identity.facts.method': 'password', 'identity.facts.strategy': 'local' });

      const p = await session({}, true);
      await issuer.set(p, 'cart', ['pen']);
      const pending = await get('args', { Cookie: app.cookie(p.id) });
      expect(pending.body).to.deep.eq({ identity: null, session: { id: p.id, state: 'pending' }, sessionId: p.id, cart: ['pen'] });

      const none = await get('args');
      expect(none.body).to.deep.eq({ identity: null, session: null, sessionId: null, cart: '<undefined>' });
    });
  });
});
