import assert from 'node:assert/strict';
import 'mocha';
import { ALICE, FakeMfaStep, WRONG, pw } from '@spinajs/authn-testing';
import { RecordingActionHook } from '@spinajs/hooks/testing';
import sinon from 'sinon';

import { MfaEnrolments, MfaStep } from '../../src/index.js';
import type { AuthenticationResult, AuthnFacts, IdentityRef } from '../../src/index.js';
import { KIT_MFA_STEP, bind } from '../behaviour/harness.js';
import type { CoreOptions, CoreParts } from '../behaviour/harness.js';
import { aliceSession, bearer, callKeys, ctx, failure, identityKeys, login, pendingAlice, pendingOf, reasonsOf, seed, success, useCoreApp } from '../support/core-app.js';
import type { CoreApp } from '../support/core-app.js';
import { FakeMfaEnrolments } from '../support/mfa-enrolments.js';

const NOW = new Date('2026-10-03T10:00:00Z');
const FACTS: AuthnFacts = { method: 'password', strategy: 'local', assurance: 'aal1', mfa: [], authenticatedAt: NOW };

/** Lists the kit step and `extra`, in this order or with the kit step last. */
const withSteps = (extra: readonly FakeMfaStep[], order: 'kit-first' | 'kit-last' = 'kit-first'): CoreOptions => {
  const kit = { name: 'fake', service: KIT_MFA_STEP };
  const listed = extra.map((s) => ({ name: s.name, service: `Step_${s.name}` }));
  return {
    register: (c) => extra.forEach((s) => bind(c, MfaStep, `Step_${s.name}`, s)),
    raw: { authn: { mfa: { steps: order === 'kit-first' ? [kit, ...listed] : [...listed, kit] } } },
  };
};

const stateOf = async (p: CoreParts, sessionId: string) => (await p.sessions.restore(sessionId))?.handle.state;

describe('DefaultAuthnService: the second factor of a login', function () {
  this.timeout(30000);

  const boot = useCoreApp();

  describe('a login that needs a step', () => {
    it('gets a pending session, audited as mfa.challenge and not as a login', async () => {
      const p = await boot();
      const a = await seed(p);
      p.step.enrol(a);
      const r = await login(p);
      assert.strictEqual(r.status, 'mfa_required');
      assert.deepStrictEqual([...r.steps], [p.step.name]);
      assert.strictEqual(r.pending.state, 'pending');
      const [challenge] = p.events.ofType('mfa.challenge');
      assert.ok(challenge.session && challenge.session !== r.pending.id);
      assert.deepStrictEqual(p.events.ofType('login'), []);
    });

    it('answers invalid_credentials, not a rejection, when the MFA policy fails after the password verified (A02)', async () => {
      const p = await boot();
      await seed(p);
      sinon.stub(p.step, 'enrolled').rejects(new RangeError('mfa store down'));
      failure(await login(p), 'invalid_credentials');
      const [e] = p.events.ofType('login');
      assert.deepStrictEqual([e.outcome, e.reason, e.data], ['failure', 'policy_error', { error: 'RangeError' }]);
      assert.deepStrictEqual(await p.sessions.storage.storedKeys(), []);
    });
  });

  for (const [method, action, start] of [
    ['completeMfa', 'authn.mfa.verify', async (p: CoreApp) => (await pendingAlice(p)).pending],
    [
      'stepUp',
      'authn.session.stepUp',
      async (p: CoreApp) => {
        const { a, session } = await aliceSession(p);
        p.step.enrol(a);
        return session;
      },
    ],
  ] as const) {
    it(`${method} refuses a step longer than 64 or a response longer than 65536 characters as malformed: counted, seen by no hook, verified by no step`, async () => {
      const recorder = new RecordingActionHook([action]);
      const p = await boot({ hooks: [recorder] });
      const session = await start(p);
      failure(await p.service[method](session, 's'.repeat(65), '000000', ctx()), 'invalid_credentials');
      failure(await p.service[method](session, p.step.name, '0'.repeat(65537), ctx()), 'invalid_credentials');
      assert.deepStrictEqual(reasonsOf(p, 'mfa.verify'), ['malformed', 'malformed']);
      assert.strictEqual(callKeys(p.attempts, 'mfa').length, 2);
      assert.deepStrictEqual(recorder.calls, []);
      assert.strictEqual(p.step.verifyCalls.length, 0);
      const stored = await p.sessions.restore(session.id);
      assert.deepStrictEqual([stored?.handle.state, stored?.facts.assurance], [session.state, 'aal1']);
    });
  }

  describe('completeMfa', () => {
    it('elevates the pending session to aal2 with the passed step, rotates it, and audits mfa.verify and login', async () => {
      const p = await boot();
      const { a, pending } = await pendingAlice(p);
      p.events.clear();
      const r = success(await p.service.completeMfa(pending, p.step.name, p.step.nextCode(a), ctx()));
      assert.deepStrictEqual(r.identity, a);
      assert.strictEqual(r.facts.assurance, 'aal2');
      assert.deepStrictEqual([...r.facts.mfa], [p.step.name]);
      assert.strictEqual(r.facts.method, 'password');
      assert.strictEqual(r.facts.strategy, 'local');
      assert.ok(r.session && r.session.state === 'active' && r.session.id !== pending.id, 'a new active id');
      assert.strictEqual(await p.sessions.restore(pending.id), null, 'the pending id is dead');
      const stored = await p.sessions.restore(r.session.id);
      assert.strictEqual(stored?.facts.assurance, 'aal2');
      assert.ok(r.facts.sessionHandle && r.facts.sessionHandle === stored.facts.sessionHandle);
      assert.ok(!('authenticatedAt' in r.facts));
      assert.deepStrictEqual(
        p.events.all().map((e) => `${e.type}:${e.outcome}`),
        ['mfa.verify:success', 'login:success'],
      );
      assert.ok(p.events.all().every((e) => e.session === r.facts.sessionHandle && e.identity?.id === a.id && e.strategy === 'local'));
    });

    it('counts the mfa flow with the identity keys before verifying, and gives them back on success (D14)', async () => {
      const p = await boot();
      const { a, pending } = await pendingAlice(p);
      const verify = sinon.spy(p.step, 'verify');
      success(await p.service.completeMfa(pending, p.step.name, p.step.nextCode(a), ctx()));
      assert.deepStrictEqual(callKeys(p.attempts, 'mfa'), [identityKeys(a)]);
      assert.deepStrictEqual(callKeys(p.succeeds, 'mfa'), [identityKeys(a)]);
      assert.ok(p.attempts.lastCall.calledBefore(verify.firstCall) && p.succeeds.lastCall.calledAfter(verify.firstCall));
    });

    it('builds the mfa keys without an ip as `<id>|` and no ip key (D14)', async () => {
      const p = await boot();
      const { a, pending } = await pendingAlice(p);
      failure(await p.service.completeMfa(pending, p.step.name, 'wrong', ctx({ ip: undefined })), 'invalid_credentials');
      assert.deepStrictEqual(callKeys(p.attempts, 'mfa'), [identityKeys(a, null)]);
    });

    it('refuses once the mfa account key is spent, verifying nothing, and audits throttle.block', async () => {
      const p = await boot();
      const { a, pending } = await pendingAlice(p);
      for (let i = 0; i < 3; i++) failure(await p.service.completeMfa(pending, p.step.name, 'wrong', ctx({ now: NOW })), 'invalid_credentials');
      const calls = p.step.verifyCalls.length;
      const r = failure(await p.service.completeMfa(pending, p.step.name, p.step.nextCode(a), ctx({ now: NOW })), 'throttled');
      assert.strictEqual(r.retryAfterSeconds, 1);
      assert.strictEqual(p.step.verifyCalls.length, calls, 'nothing verified');
      assert.deepStrictEqual(
        p.events.ofType('throttle.block').map((e) => e.identity),
        [a],
      );
      assert.strictEqual(await stateOf(p, pending.id), 'pending');
      success(await p.service.completeMfa(pending, p.step.name, p.step.nextCode(a), ctx({ now: new Date(NOW.getTime() + 1000) })));
    });

    it('fails a wrong code, keeps the session pending, and audits mfa.verify without the code', async () => {
      const p = await boot();
      const { pending } = await pendingAlice(p);
      failure(await p.service.completeMfa(pending, p.step.name, 'wrong-code-123', ctx()), 'invalid_credentials');
      assert.strictEqual(await stateOf(p, pending.id), 'pending');
      assert.deepStrictEqual(reasonsOf(p, 'mfa.verify'), ['invalid_code']);
      const json = JSON.stringify(p.events.all());
      for (const secret of ['wrong-code-123', pending.id]) assert.ok(!json.includes(secret), secret);
      assert.deepStrictEqual(callKeys(p.succeeds, 'mfa'), []);
    });

    it('takes any of the required steps, not only the first', async () => {
      const second = new FakeMfaStep({ name: 'second' });
      const p = await boot(withSteps([second]));
      const a = await seed(p);
      p.step.enrol(a);
      second.enrol(a);
      const r = success(await p.service.completeMfa(pendingOf(await login(p)), 'second', second.nextCode(a), ctx()));
      assert.deepStrictEqual([...r.facts.mfa], ['second']);
    });

    it('refuses a step the pending session does not require, verifying nothing', async () => {
      const second = new FakeMfaStep({ name: 'second' });
      const p = await boot(withSteps([second]));
      const { a, pending } = await pendingAlice(p);
      failure(await p.service.completeMfa(pending, 'second', second.nextCode(a), ctx()), 'invalid_credentials');
      failure(await p.service.completeMfa(pending, 'kit-no-step', 'x', ctx()), 'invalid_credentials');
      assert.deepStrictEqual(second.verifyCalls, []);
      assert.deepStrictEqual(reasonsOf(p, 'mfa.verify'), ['unknown_step', 'unknown_step']);
      assert.strictEqual(await stateOf(p, pending.id), 'pending');
    });

    it('refuses an expired pending session without counting', async () => {
      const clock = sinon.useFakeTimers({ now: NOW, toFake: ['Date'] });
      const p = await boot({}, { authn: { session: { pendingTtlSeconds: 300 } } });
      const { a, pending } = await pendingAlice(p);
      clock.tick(301_000);
      failure(await p.service.completeMfa(pending, p.step.name, p.step.nextCode(a), ctx()), 'invalid_credentials');
      assert.deepStrictEqual(callKeys(p.attempts, 'mfa'), []);
      assert.strictEqual(p.step.verifyCalls.length, 0);
    });

    it('under force refuses the forced step for an identity not enrolled in it, without verifying', async () => {
      const forced = new FakeMfaStep({ name: 'forced' });
      const p = await boot(withSteps([forced], 'kit-last'), { authn: { mfa: { policy: { force: true } } } });
      const a = await seed(p);
      const r = await login(p);
      assert.strictEqual(r.status, 'mfa_required');
      assert.deepStrictEqual([...r.steps], ['forced']);
      failure(await p.service.completeMfa(r.pending, 'forced', forced.nextCode(a), ctx()), 'invalid_credentials');
      assert.deepStrictEqual(forced.verifyCalls, []);
      assert.deepStrictEqual(reasonsOf(p, 'mfa.verify'), ['not_enrolled']);
      assert.strictEqual(callKeys(p.attempts, 'mfa').length, 1, 'still counted');
    });

    it('refuses an active or an unknown session without counting', async () => {
      const p = await boot();
      const { a, session } = await aliceSession(p);
      p.step.enrol(a);
      failure(await p.service.completeMfa(session, p.step.name, p.step.nextCode(a), ctx()), 'invalid_credentials');
      failure(await p.service.completeMfa({ id: 'no-such-session', state: 'pending' }, p.step.name, '000000', ctx()), 'invalid_credentials');
      assert.strictEqual((await p.sessions.restore(session.id))?.facts.assurance, 'aal1', 'the active session is unchanged');
      assert.deepStrictEqual(callKeys(p.attempts, 'mfa'), []);
      assert.strictEqual(p.step.verifyCalls.length, 0);
    });

    it('completes with a recovery code through the first enrolled step that takes them (D6)', async () => {
      const early = new FakeMfaStep({ name: 'early' });
      const plain = new FakeMfaStep({ name: 'plain', recoveryCodes: false });
      const earlyRecovery = sinon.stub(early, 'verifyRecovery').resolves(true);
      const p = await boot(withSteps([early, plain], 'kit-last'));
      const a = await seed(p);
      plain.enrol(a);
      p.step.enrol(a);
      const pending = pendingOf(await login(p));
      const [code] = await p.step.regenerateRecoveryCodes!(a);
      failure(await p.service.completeMfa(pending, 'recovery', p.step.nextCode(a), ctx()), 'invalid_credentials');
      const r = success(await p.service.completeMfa(pending, 'recovery', code, ctx()));
      assert.strictEqual(r.facts.assurance, 'aal2');
      assert.deepStrictEqual([...r.facts.mfa], ['recovery']);
      assert.strictEqual(earlyRecovery.callCount, 0, 'a step the identity is not enrolled in is not asked');
      assert.strictEqual(callKeys(p.attempts, 'mfa').length, 2, 'recovery codes count in the mfa flow');
      failure(await p.service.completeMfa(pendingOf(await login(p)), 'recovery', code, ctx()), 'invalid_credentials');
    });

    it('refuses an identity banned between the two steps and ends its pending session', async () => {
      const p = await boot();
      const { a, pending } = await pendingAlice(p);
      p.identities.setStatus(a, { banned: true });
      failure(await p.service.completeMfa(pending, p.step.name, p.step.nextCode(a), ctx()), 'invalid_credentials');
      assert.deepStrictEqual(
        [...p.events.ofType('login'), ...p.events.ofType('mfa.verify')].map((e) => `${e.type}:${e.outcome}:${e.reason}`),
        ['login:failure:banned'],
      );
      assert.strictEqual(await p.sessions.restore(pending.id), null);
      assert.deepStrictEqual(callKeys(p.succeeds, 'mfa'), []);
    });

    it('refuses a pending session for which the policy now requires no step (D15)', async () => {
      const p = await boot();
      const pending = await p.sessions.issue(await seed(p), FACTS, { pending: { steps: [] } });
      failure(await p.service.completeMfa(pending, p.step.name, '000000', ctx()), 'invalid_credentials');
      assert.strictEqual(p.step.verifyCalls.length, 0);
      assert.deepStrictEqual(reasonsOf(p, 'mfa.verify'), ['no_steps']);
    });
  });

  describe('enrolments in steps authn.mfa.steps does not list: never the password alone', () => {
    const NO_STEPS = { raw: { authn: { mfa: { steps: [] } } } };

    /** Alice, and a source in which she confirmed `steps`. */
    async function enrolled(steps: readonly string[], opts: CoreOptions = {}, config = {}): Promise<{ p: CoreApp; a: IdentityRef; source: FakeMfaEnrolments }> {
      const source = new FakeMfaEnrolments();
      const p = await boot({ ...opts, register: (c) => bind(c, MfaEnrolments, 'KitEnrolments', source) }, config);
      const a = await seed(p);
      source.confirmed = { [a.id]: steps };
      return { p, a, source };
    }

    async function refusedLogin(p: CoreApp, a: IdentityRef, reason: string, data: unknown): Promise<AuthenticationResult> {
      const refused = failure(await login(p), 'invalid_credentials');
      const events = p.events.all();
      assert.deepStrictEqual(
        events.map((e) => `${e.type}:${e.outcome}:${e.reason}`),
        [`login:failure:${reason}`],
      );
      assert.deepStrictEqual(events[0].identity, a);
      assert.deepStrictEqual(events[0].data, data);
      assert.deepStrictEqual(await p.sessions.storage.storedKeys(), [], 'no session, pending or active');
      assert.strictEqual(p.succeeds.callCount, 0, 'the refusal clears no backoff');
      return refused;
    }

    it('refuses the password login with the client answer of a wrong password, auditing the unlisted steps', async () => {
      const { p, a } = await enrolled(['totp'], NO_STEPS);
      const refused = await refusedLogin(p, a, 'mfa_step_not_listed', { steps: ['totp'] });
      assert.deepStrictEqual(await p.service.authenticate(pw(ALICE.login, WRONG), ctx()), refused, 'alike');
    });

    it('refuses under force too, where the pending session could enrol a new step with the password alone', async () => {
      const { p, a } = await enrolled(['totp'], {}, { authn: { mfa: { policy: { force: true } } } });
      await refusedLogin(p, a, 'mfa_step_not_listed', { steps: ['totp'] });
    });

    it('refuses, auditing the steps, when a source reports a listed step that step says is not enrolled', async () => {
      const { p, a } = await enrolled(['fake']);
      const refused = await refusedLogin(p, a, 'mfa_enrolment_mismatch', { steps: ['fake'] });
      assert.deepStrictEqual(await p.service.authenticate(pw(ALICE.login, WRONG), ctx()), refused, 'alike');
    });

    it('lets an identity without an enrolment log in with the password', async () => {
      const { p, source } = await enrolled([], NO_STEPS);
      source.confirmed = { someone: ['totp'] };
      assert.strictEqual(success(await login(p)).session?.state, 'active');
    });

    it('runs the second step once the step is listed and enrolled', async () => {
      const { p, a } = await enrolled(['fake']);
      p.step.enrol(a);
      const done = success(await p.service.completeMfa(pendingOf(await login(p)), p.step.name, p.step.nextCode(a), ctx()));
      assert.strictEqual(done.facts.assurance, 'aal2');
    });

    it('fails closed when a source throws: policy_error, no session', async () => {
      const { p, a, source } = await enrolled([], NO_STEPS);
      sinon.stub(source, 'stepsOf').rejects(new RangeError('mfa store down'));
      await refusedLogin(p, a, 'policy_error', { error: 'RangeError' });
    });

    it('leaves logins other than password alone (D13)', async () => {
      const { p, a } = await enrolled(['totp'], NO_STEPS);
      p.tokens.set('alice-token', a);
      success(await p.service.authenticate(bearer('alice-token'), ctx({ purpose: 'request' })));
      const r = success(await p.service.authenticate({ kind: 'kit-attributed-login', id: a }, ctx()));
      assert.strictEqual(r.session?.state, 'active');
    });

    it('completeMfa refuses, elevating nothing, when the policy now finds an unlisted or mismatched step or throws', async () => {
      const { p, a, source } = await enrolled([]);
      p.step.enrol(a);
      const pending = pendingOf(await login(p));
      await p.step.disable(a);
      p.events.clear();
      const complete = async () => failure(await p.service.completeMfa(pending, p.step.name, p.step.nextCode(a), ctx()), 'invalid_credentials');
      source.confirmed = { [a.id]: ['totp'] };
      await complete();
      source.confirmed = { [a.id]: [p.step.name] };
      await complete();
      sinon.stub(source, 'stepsOf').rejects(new RangeError('mfa store down'));
      await complete();
      assert.deepStrictEqual(
        p.events.all().map((e) => [e.type, e.outcome, e.reason, e.data]),
        [
          ['mfa.verify', 'failure', 'mfa_step_not_listed', { steps: ['totp'] }],
          ['mfa.verify', 'failure', 'mfa_enrolment_mismatch', { steps: [p.step.name] }],
          ['mfa.verify', 'failure', 'step_error', { error: 'RangeError' }],
        ],
      );
      assert.strictEqual(await stateOf(p, pending.id), 'pending', 'not elevated');
      assert.strictEqual(p.step.verifyCalls.length, 0);
    });
  });
});
