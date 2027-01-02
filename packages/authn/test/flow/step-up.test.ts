import assert from 'node:assert/strict';
import 'mocha';

import type { AuthenticationResult, IdentityRef, SessionHandle } from '../../src/index.js';
import type { CoreParts } from '../behaviour/harness.js';
import { aliceSession, callKeys, ctx, failure, identityKeys, login, pendingAlice, pendingOf, seed, success, useCoreApp } from '../support/core-app.js';

const NOW = new Date('2026-10-21T10:00:00Z');

describe('AuthnService.stepUp (FLOW-1)', function () {
  this.timeout(30000);

  const boot = useCoreApp();

  /** An aal1 password session of alice, who enrols in the kit step after the login. */
  async function aal1Alice(p: CoreParts, enrol = true): Promise<{ a: IdentityRef; session: SessionHandle }> {
    const { a, session } = await aliceSession(p);
    assert.strictEqual((await p.sessions.restore(session.id))?.facts.assurance, 'aal1');
    if (enrol) p.step.enrol(a);
    return { a, session };
  }

  it('the right code reissues the session at aal2 under a new id and audits mfa.verify and session.rotate', async () => {
    const p = await boot();
    const { a, session } = await aal1Alice(p);
    await p.sessions.set(session, 'ActiveRole', 'editor');
    p.events.clear();

    const r = success(await p.service.stepUp(session, p.step.name, p.step.nextCode(a), ctx()));

    assert.deepStrictEqual(r.identity, a);
    assert.ok(r.session && r.session.state === 'active' && r.session.id !== session.id, 'a new active id');
    assert.strictEqual(r.facts.assurance, 'aal2');
    assert.deepStrictEqual([...r.facts.mfa], [p.step.name]);
    assert.strictEqual(r.facts.method, 'password');
    assert.strictEqual(r.facts.strategy, 'local');
    assert.strictEqual(await p.sessions.restore(session.id), null, 'the aal1 id is dead');
    const stored = await p.sessions.restore(r.session.id);
    assert.strictEqual(stored?.facts.assurance, 'aal2');
    assert.strictEqual(stored?.data.get('ActiveRole'), 'editor', 'the session data is kept');
    assert.ok(r.facts.sessionHandle && r.facts.sessionHandle === stored.facts.sessionHandle);
    assert.deepStrictEqual(
      p.events.all().map((e) => `${e.type}:${e.outcome}`),
      ['mfa.verify:success', 'session.rotate:success'],
    );
    assert.ok(p.events.all().every((e) => e.session === r.facts.sessionHandle && e.identity?.id === a.id));
  });

  it('counts the mfa flow with the identity keys and gives them back on success', async () => {
    const p = await boot();
    const { a, session } = await aal1Alice(p);
    success(await p.service.stepUp(session, p.step.name, p.step.nextCode(a), ctx()));
    assert.deepStrictEqual(callKeys(p.attempts, 'mfa'), [identityKeys(a)]);
    assert.deepStrictEqual(callKeys(p.succeeds, 'mfa'), [identityKeys(a)]);
  });

  it('a wrong code fails, keeps the session at aal1 and counts in the mfa throttle until it blocks', async () => {
    const p = await boot();
    const { a, session } = await aal1Alice(p);

    failure(await p.service.stepUp(session, p.step.name, 'wrong-code-123', ctx({ now: NOW })), 'invalid_credentials');
    assert.strictEqual((await p.sessions.restore(session.id))?.facts.assurance, 'aal1', 'the session is unchanged');
    assert.deepStrictEqual(
      p.events.ofType('mfa.verify').map((e) => `${e.outcome}:${e.reason}`),
      ['failure:invalid_code'],
    );
    assert.deepStrictEqual(callKeys(p.attempts, 'mfa'), [identityKeys(a)]);
    assert.deepStrictEqual(callKeys(p.succeeds, 'mfa'), [], 'a failure gives nothing back');

    let blocked: AuthenticationResult | undefined;
    for (let i = 0; i < 20 && blocked === undefined; i++) {
      const r = await p.service.stepUp(session, p.step.name, 'wrong-code-123', ctx({ now: NOW }));
      if (r.status === 'failure' && r.reason === 'throttled') blocked = r;
    }
    assert.ok(blocked, 'repeated wrong codes are throttled');
    const calls = p.step.verifyCalls.length;
    failure(await p.service.stepUp(session, p.step.name, p.step.nextCode(a), ctx({ now: NOW })), 'throttled');
    assert.strictEqual(p.step.verifyCalls.length, calls, 'a throttled step-up verifies nothing');
    assert.ok(p.events.ofType('throttle.block').length > 0);
  });

  it('a step longer than 64 or a response longer than 65536 characters fails as malformed, verifying nothing', async () => {
    const p = await boot();
    const { a, session } = await aal1Alice(p);
    p.events.clear();

    failure(await p.service.stepUp(session, 's'.repeat(65), p.step.nextCode(a), ctx()), 'invalid_credentials');
    failure(await p.service.stepUp(session, p.step.name, '0'.repeat(65537), ctx()), 'invalid_credentials');
    assert.strictEqual(p.step.verifyCalls.length, 0);
    assert.deepStrictEqual(
      p.events.ofType('mfa.verify').map((e) => `${e.outcome}:${e.reason}`),
      ['failure:malformed', 'failure:malformed'],
    );
    assert.strictEqual((await p.sessions.restore(session.id))?.facts.assurance, 'aal1');
  });

  it('a step the identity is not enrolled in fails with invalid_credentials', async () => {
    const p = await boot();
    const { a, session } = await aal1Alice(p, false);
    failure(await p.service.stepUp(session, p.step.name, p.step.nextCode(a), ctx()), 'invalid_credentials');
    assert.strictEqual(p.step.verifyCalls.length, 0, 'nothing verified');
    failure(await p.service.stepUp(session, 'kit-no-step', '123456', ctx()), 'invalid_credentials');
    assert.strictEqual((await p.sessions.restore(session.id))?.facts.assurance, 'aal1');
  });

  describe('mfaAt', () => {
    const mfaAtOf = async (p: CoreParts, h: SessionHandle | undefined) => (await p.sessions.restore(h!.id))?.facts.mfaAt?.getTime();

    it('is the time of the step at a login completion and moves with each step-up', async () => {
      const p = await boot();
      const { a } = await aal1Alice(p);
      const pending = pendingOf(await login(p, { now: NOW }));
      assert.strictEqual(await mfaAtOf(p, pending), undefined, 'a pending session answered no step yet');

      const answeredAt = new Date(NOW.getTime() + 20_000);
      const done = success(await p.service.completeMfa(pending, p.step.name, p.step.nextCode(a), ctx({ now: answeredAt })));
      assert.strictEqual(await mfaAtOf(p, done.session), answeredAt.getTime());
      assert.strictEqual(done.facts.mfaAt?.getTime(), answeredAt.getTime());

      const later = new Date(NOW.getTime() + 3_600_000);
      const up = success(await p.service.stepUp(done.session!, p.step.name, p.step.nextCode(a), ctx({ now: later })));
      assert.strictEqual(await mfaAtOf(p, up.session), later.getTime());
      assert.strictEqual((await p.sessions.restore(up.session!.id))?.facts.authenticatedAt.getTime(), NOW.getTime(), 'a step-up is no login');
    });

    it('is absent from a login without a step and stays as it was after a wrong code', async () => {
      const p = await boot();
      const { a, session } = await aal1Alice(p);
      assert.strictEqual(await mfaAtOf(p, session), undefined);

      const up = success(await p.service.stepUp(session, p.step.name, p.step.nextCode(a), ctx({ now: NOW })));
      failure(await p.service.stepUp(up.session!, p.step.name, 'wrong-code-123', ctx({ now: new Date(NOW.getTime() + 60_000) })), 'invalid_credentials');
      assert.strictEqual(await mfaAtOf(p, up.session), NOW.getTime());
    });
  });

  describe('at aal2', () => {
    async function aal2Alice(p: CoreParts): Promise<{ a: IdentityRef; session: SessionHandle }> {
      const { a, session } = await aal1Alice(p);
      const up = success(await p.service.stepUp(session, p.step.name, p.step.nextCode(a), ctx()));
      p.events.clear();
      return { a, session: up.session! };
    }

    it('a wrong code is refused, audited and counted until the throttle blocks; the session stays', async () => {
      const p = await boot();
      const { a, session } = await aal2Alice(p);
      const before = p.attempts.callCount;

      failure(await p.service.stepUp(session, p.step.name, 'wrong-code-123', ctx({ now: NOW })), 'invalid_credentials');

      assert.strictEqual(p.attempts.callCount, before + 1);
      assert.deepStrictEqual(callKeys(p.attempts, 'mfa').at(-1), identityKeys(a));
      assert.deepStrictEqual(
        p.events.all().map((e) => `${e.type}:${e.outcome}:${e.reason}`),
        ['mfa.verify:failure:invalid_code'],
      );
      assert.strictEqual((await p.sessions.restore(session.id))?.facts.assurance, 'aal2');

      let last: AuthenticationResult | undefined;
      for (let i = 0; i < 20 && !(last?.status === 'failure' && last.reason === 'throttled'); i++) last = await p.service.stepUp(session, p.step.name, 'wrong-code-123', ctx({ now: NOW }));
      failure(last!, 'throttled');
    });

    it('the right code reissues the session under a new id', async () => {
      const p = await boot();
      const { a, session } = await aal2Alice(p);

      const again = success(await p.service.stepUp(session, p.step.name, p.step.nextCode(a), ctx()));

      assert.ok(again.session && again.session.id !== session.id, 'a new id');
      assert.strictEqual(again.facts.assurance, 'aal2');
      assert.strictEqual(await p.sessions.restore(session.id), null, 'the old id is dead');
      assert.deepStrictEqual(
        p.events.all().map((e) => `${e.type}:${e.outcome}`),
        ['mfa.verify:success', 'session.rotate:success'],
      );
    });
  });

  it("a recovery code via step 'recovery' works once", async () => {
    const p = await boot();
    const { a, session } = await aal1Alice(p);
    const other = await p.sessions.issue(a, { method: 'password', strategy: 'local', assurance: 'aal1', mfa: [], authenticatedAt: new Date() });
    const [code] = await p.step.regenerateRecoveryCodes!(a);

    const r = success(await p.service.stepUp(session, 'recovery', code, ctx()));
    assert.strictEqual(r.facts.assurance, 'aal2');
    assert.deepStrictEqual([...r.facts.mfa], ['recovery']);
    assert.ok(r.facts.mfaAt, 'a recovery code is a verified second factor');

    failure(await p.service.stepUp(other, 'recovery', code, ctx()), 'invalid_credentials');
    assert.strictEqual((await p.sessions.restore(other.id))?.facts.assurance, 'aal1', 'a used code raises no other session');
  });

  describe('the factor the session signed in with is not its second factor', () => {
    /** A session of alice, enrolled in the kit step, signed in with the kit step's own factor. */
    async function signedInWithStep(p: CoreParts, pending: boolean): Promise<{ a: IdentityRef; session: SessionHandle }> {
      const a = await seed(p);
      p.step.enrol(a);
      const facts = { method: p.step.name, strategy: 'kit-codes', assurance: 'aal1' as const, mfa: [], authenticatedAt: new Date() };
      return { a, session: await p.sessions.issue(a, facts, pending ? { pending: { steps: [p.step.name] } } : undefined) };
    }

    for (const pending of [false, true]) {
      it(`${pending ? 'completeMfa' : 'stepUp'} refuses that step, verifying nothing, and takes a recovery code`, async () => {
        const p = await boot({}, { authn: { mfa: { policy: { methods: ['password', 'fake'] } } } });
        assert.strictEqual(p.step.name, 'fake');
        const { a, session } = await signedInWithStep(p, pending);
        const answer = (step: string, code: string) => (pending ? p.service.completeMfa(session, step, code, ctx()) : p.service.stepUp(session, step, code, ctx()));

        failure(await answer(p.step.name, p.step.nextCode(a)), 'invalid_credentials');
        assert.strictEqual(p.step.verifyCalls.length, 0, 'nothing verified');
        assert.deepStrictEqual(
          p.events.ofType('mfa.verify').map((e) => `${e.outcome}:${e.reason}`),
          ['failure:same_factor'],
        );
        assert.strictEqual((await p.sessions.restore(session.id))?.facts.assurance, 'aal1');

        const [code] = await p.step.regenerateRecoveryCodes!(a);
        assert.strictEqual(success(await answer('recovery', code)).facts.assurance, 'aal2');
      });
    }
  });

  it('refuses an identity banned since its login, audited as mfa.verify, and ends its session', async () => {
    const p = await boot();
    const { a, session } = await aal1Alice(p);
    p.events.clear();
    p.identities.setStatus(a, { banned: true });

    failure(await p.service.stepUp(session, p.step.name, p.step.nextCode(a), ctx()), 'invalid_credentials');

    assert.deepStrictEqual(
      p.events.all().map((e) => `${e.type}:${e.outcome}:${e.reason}`),
      ['mfa.verify:failure:banned'],
    );
    assert.strictEqual(await p.sessions.restore(session.id), null);
    assert.deepStrictEqual(callKeys(p.succeeds, 'mfa'), []);
  });

  it('refuses a pending session', async () => {
    const p = await boot();
    const { a, pending } = await pendingAlice(p);

    failure(await p.service.stepUp(pending, p.step.name, p.step.nextCode(a), ctx()), 'invalid_credentials');
    assert.strictEqual((await p.sessions.restore(pending.id))?.handle.state, 'pending');
  });

  it('refuses an impersonated session: the target factor must not raise the impersonator', async () => {
    const p = await boot();
    const a = await seed(p);
    p.step.enrol(a);
    const session = await p.sessions.issue(a, { method: 'password', strategy: 'local', assurance: 'aal1', mfa: [], authenticatedAt: new Date(), impersonator: { type: 'user', id: 'admin' } });

    failure(await p.service.stepUp(session, p.step.name, p.step.nextCode(a), ctx()), 'invalid_credentials');
    assert.strictEqual(p.step.verifyCalls.length, 0, 'nothing verified');
    assert.strictEqual((await p.sessions.restore(session.id))?.facts.assurance, 'aal1');
  });
});
