import assert from 'node:assert/strict';
import 'mocha';
import { ALICE, BOB, IP_A, WRONG, pw } from '@spinajs/authn-testing';
import { RecordingActionHook } from '@spinajs/hooks/testing';
import sinon from 'sinon';

import { ACTIVE_ROLE_KEY, FreshAuthCheck, AuthnImpersonationService, activeRoleCeiling, isFresh, isMfaFresh } from '../../src/index.js';
import type { AuthnEvent, AuthnEventType, AuthnFacts, IdentityRef, SessionHandle } from '../../src/index.js';
import { Session } from '../../src/contracts/session-state.js';
import type { CoreOptions, CoreParts } from '../behaviour/harness.js';
import { ctx as contextOf, seed, useCoreApp } from '../support/core-app.js';

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const T0 = new Date('2026-10-03T10:00:00Z');
const at = (ms: number) => new Date(T0.getTime() + ms);
/** Where live sessions keep the start of an impersonation; only the cases that damage it write there. */
const BLOCK = 'Impersonation';

const ctx = (now: Date = T0) => contextOf({ now });
const nonEmptyString = (v: unknown): boolean => typeof v === 'string' && v !== '';

describe('AuthnImpersonationService', function () {
  this.timeout(30000);

  const start = useCoreApp();

  interface Booted {
    p: CoreParts;
    svc: AuthnImpersonationService;
    a: IdentityRef;
    b: IdentityRef;
  }

  async function boot(impersonation?: Record<string, unknown>, opts: CoreOptions = {}, authn: Record<string, unknown> = {}): Promise<Booted> {
    const p = await start({ ...opts, raw: { authn: { ...authn, ...(impersonation ? { impersonation } : {}), freshAuth: { maxAgeSeconds: 300 } } } });
    return { p, a: await seed(p), b: await seed(p, BOB), svc: await p.child.resolve(AuthnImpersonationService) };
  }

  const ADMIN: AuthnFacts = { method: 'password', strategy: 'local', assurance: 'aal2', mfa: ['fake'], authenticatedAt: T0, mfaAt: T0 };

  const issue = (p: CoreParts, id: IdentityRef, over: Partial<AuthnFacts> = {}, pending = false): Promise<SessionHandle> => p.sessions.issue(id, { ...ADMIN, ...over }, pending ? { pending: { steps: ['fake'] } } : undefined);

  const events = (p: CoreParts, type: AuthnEventType): readonly AuthnEvent[] => p.events.ofType(type);

  const reasons = (p: CoreParts, type: AuthnEventType): (string | undefined)[] => events(p, type).map((e) => e.reason);

  async function started(b: Booted, now: Date = T0): Promise<{ admin: SessionHandle; imp: SessionHandle }> {
    const admin = await issue(b.p, b.a);
    const r = await b.svc.start(admin, b.b, ctx(now));
    assert.ok(r.ok, 'impersonation starts');
    return { admin, imp: r.session };
  }

  const storeDown = () => new TypeError('store down');
  const revokeFails = (p: CoreParts, { id }: SessionHandle) => sinon.stub(p.sessions, 'revoke').callThrough().withArgs(sinon.match({ id })).rejects(storeDown());

  /** Another process ends the session right before the service does. */
  function revokedElsewhere(p: CoreParts, { id }: SessionHandle): void {
    const revoke = sinon.stub(p.sessions, 'revoke').callThrough();
    revoke.withArgs(sinon.match({ id })).callsFake(async (h) => {
      await revoke.wrappedMethod.call(p.sessions, h);
      return revoke.wrappedMethod.call(p.sessions, h);
    });
  }

  /** The sessions of `of` end while the service issues the next one. */
  function endedWhileIssuing({ p, svc }: Booted, of: IdentityRef): void {
    const issuing = sinon.stub(p.sessions, 'issue');
    issuing.callsFake(async (...args) => {
      await svc.endFor(of);
      return issuing.wrappedMethod.apply(p.sessions, args);
    });
  }

  describe('start', () => {
    it('issues a new session for the target that carries the impersonator and revokes the actor session', async () => {
      const booted = await boot();
      const { p, svc, a, b } = booted;
      const admin = await issue(p, a);
      const r = await svc.start(admin, b, ctx(at(10 * SECOND)));
      assert.ok(r.ok);
      assert.notStrictEqual(r.session.id, admin.id);
      assert.strictEqual(r.session.state, 'active');
      assert.strictEqual(await p.sessions.restore(admin.id), null, 'the actor session is revoked');
      const stored = await p.sessions.restore(r.session.id);
      assert.ok(stored);
      assert.deepStrictEqual(stored.identity, b);
      assert.deepStrictEqual(stored.facts.impersonator, { type: 'user', id: a.id });
      const [e] = events(p, 'impersonation.start');
      assert.strictEqual(e.outcome, 'success');
      assert.deepStrictEqual(e.identity, b);
      assert.deepStrictEqual(e.actor, { type: 'user', id: a.id });
      assert.strictEqual(e.session, stored.facts.sessionHandle);
      assert.strictEqual(e.ip, IP_A);
      const text = JSON.stringify(p.events.all());
      assert.ok(!text.includes(admin.id) && !text.includes(r.session.id), 'raw session ids never reach an event');
    });

    it('keeps the actor authentication time, method and assurance, so the new session is not fresh because it is new (M6)', async () => {
      const { p, svc, a, b } = await boot();
      const admin = await issue(p, a, { authenticatedAt: at(-200 * SECOND) });
      const r = await svc.start(admin, b, ctx(T0));
      assert.ok(r.ok);
      const stored = await p.sessions.restore(r.session.id);
      const { sessionHandle: _h, ...facts } = stored!.facts;
      assert.deepStrictEqual(facts, { ...ADMIN, authenticatedAt: at(-200 * SECOND), impersonator: { type: 'user', id: a.id } });
    });

    it('asks the start hook, which asks the guard, with the actor principal built through PrincipalFactory', async () => {
      const { p, svc, a, b } = await boot();
      const admin = await issue(p, a);
      const handle = (await p.sessions.restore(admin.id))?.facts.sessionHandle;
      assert.ok((await svc.start(admin, b, ctx())).ok);
      assert.strictEqual(p.guard.calls.length, 1);
      const [call] = p.guard.calls;
      assert.strictEqual(call.actor.id, a.id);
      assert.strictEqual(call.actor.authn?.assurance, 'aal2');
      assert.strictEqual(call.actor.authn?.impersonator, undefined);
      assert.ok(nonEmptyString(handle));
      assert.strictEqual(call.actor.authn?.sessionHandle, handle, 'the session the actor acts through');
      assert.deepStrictEqual(call.target, b);
      assert.ok(p.principals.calls.some((c) => c.id.id === a.id));
    });

    it('refuses what the guard refuses and leaves the actor session intact', async () => {
      const { p, svc, a, b } = await boot();
      const admin = await issue(p, a);
      for (const code of ['forbidden', 'protected_role', 'escalation'] as const) {
        await p.guard.deny(code);
        assert.deepStrictEqual(await svc.start(admin, b, ctx()), { ok: false });
      }
      assert.ok(await p.sessions.restore(admin.id));
      assert.deepStrictEqual(reasons(p, 'impersonation.start'), ['hook:forbidden', 'hook:protected_role', 'hook:escalation']);
      assert.strictEqual((await p.sessions.storage.storedKeys()).length, 1);
    });

    it('refuses when the start hook throws', async () => {
      const { p, svc, a, b } = await boot();
      sinon.stub(p.guard, 'allowed').rejects(new RangeError('authz down'));
      const admin = await issue(p, a);
      assert.deepStrictEqual(await svc.start(admin, b, ctx()), { ok: false });
      assert.ok(await p.sessions.restore(admin.id));
      const [e] = events(p, 'impersonation.start');
      assert.strictEqual(e.reason, 'hook_error');
      assert.deepStrictEqual(e.data, { hook: 'FakeImpersonationStartHook', failure: 'error' });
    });

    it('asks no ImpersonationGuard itself: the before hooks on authn.impersonation.start decide', async () => {
      const allowing = new RecordingActionHook(['authn.impersonation.start']);
      const { p, svc, a, b } = await boot(undefined, { startHook: false, hooks: [allowing] });
      await p.guard.deny('forbidden');
      const admin = await issue(p, a);
      const r = await svc.start(admin, b, ctx());
      assert.ok(r.ok, 'the hook let it start');
      assert.strictEqual(p.guard.calls.length, 0);
      const [before] = allowing.calls.filter((c) => c.phase === 'before');
      const input = before.input as { actor: { id: string; authn?: { sessionHandle?: string } }; target: IdentityRef };
      assert.strictEqual(input.actor.id, a.id);
      assert.deepStrictEqual(input.target, b);
    });

    it('refuses every start with no_guard while no hook watches authn.impersonation.start', async () => {
      const { p, svc, a, b } = await boot(undefined, { startHook: false });
      const admin = await issue(p, a);
      assert.deepStrictEqual(await svc.start(admin, b, ctx()), { ok: false });
      assert.ok(await p.sessions.restore(admin.id));
      assert.deepStrictEqual(reasons(p, 'impersonation.start'), ['no_guard']);
      assert.strictEqual(p.guard.calls.length, 0);
    });

    it('fails boot when a required neighbour is not registered', async () => {
      await assert.rejects(boot(undefined, { omit: ['SessionIssuer'] }), /SessionIssuer.*is not registered at container/);
    });

    it('is off when no ImpersonationGuard is registered', async () => {
      const { p, svc, a, b } = await boot(undefined, { omit: ['ImpersonationGuard'] });
      const admin = await issue(p, a);
      assert.deepStrictEqual(await svc.start(admin, b, ctx()), { ok: false });
      assert.ok(await p.sessions.restore(admin.id));
      assert.deepStrictEqual(reasons(p, 'impersonation.start'), ['no_guard']);
    });

    it('refuses nesting: an impersonation session cannot start another', async () => {
      const booted = await boot();
      const { p, svc, b } = booted;
      const { imp } = await started(booted);
      const carol = p.identities.add({ login: 'carol@example.test' });
      p.guard.calls.length = 0;
      assert.deepStrictEqual(await svc.start(imp, carol, ctx()), { ok: false });
      assert.ok(await p.sessions.restore(imp.id), 'the impersonation goes on');
      assert.strictEqual(p.guard.calls.length, 0);
      const e = events(p, 'impersonation.start').at(-1);
      assert.strictEqual(e?.reason, 'nested');
      assert.deepStrictEqual(e?.identity, carol);
      assert.deepStrictEqual(e?.actor, b);
    });

    it('refuses self-impersonation', async () => {
      const { p, svc, a } = await boot();
      const admin = await issue(p, a);
      assert.deepStrictEqual(await svc.start(admin, a, ctx()), { ok: false });
      assert.ok(await p.sessions.restore(admin.id));
      assert.deepStrictEqual(reasons(p, 'impersonation.start'), ['self']);
    });

    it('refuses a target whose status does not allow a login, or that is not a user', async () => {
      const { p, svc, a } = await boot();
      const admin = await issue(p, a);
      const banned = p.identities.add({ login: 'x1', status: { banned: true } });
      const deleted = p.identities.add({ login: 'x2', status: { deleted: true } });
      const inactive = p.identities.add({ login: 'x3', status: { active: false } });
      const unknown: IdentityRef = { type: 'user', id: 'nobody' };
      const service = p.identities.add({ type: 'service', login: 'svc' });
      for (const t of [banned, deleted, inactive, unknown, service, { type: 'user', id: '' }, undefined as unknown as IdentityRef]) {
        assert.deepStrictEqual(await svc.start(admin, t, ctx()), { ok: false });
      }
      assert.ok(await p.sessions.restore(admin.id));
      assert.deepStrictEqual(reasons(p, 'impersonation.start'), ['target_banned', 'target_deleted', 'target_inactive', 'target_unknown_identity', 'non_user_target', 'invalid_target', 'invalid_target']);
      assert.strictEqual((await p.sessions.storage.storedKeys()).length, 1);
    });

    it('refuses an actor whose own status no longer allows a login', async () => {
      const { p, svc, a, b } = await boot();
      const admin = await issue(p, a);
      p.identities.setStatus(a, { banned: true });
      assert.deepStrictEqual(await svc.start(admin, b, ctx()), { ok: false });
      assert.deepStrictEqual(reasons(p, 'impersonation.start'), ['banned']);
    });

    it('refuses a pending, an unknown or a malformed session', async () => {
      const { p, svc, a, b } = await boot();
      const pending = await issue(p, a, {}, true);
      for (const s of [pending, { id: 'nope', state: 'active' } as SessionHandle, { id: '' } as SessionHandle]) {
        assert.deepStrictEqual(await svc.start(s, b, ctx()), { ok: false });
      }
      assert.deepStrictEqual(reasons(p, 'impersonation.start'), Array(3).fill('not_active'));
    });

    it('requireMfa (default true) needs an aal2 session; false takes any active session (D2)', async () => {
      const aal1 = { assurance: 'aal1', mfa: [] } as const;
      const strict = await boot();
      assert.deepStrictEqual(await strict.svc.start(await issue(strict.p, strict.a, aal1), strict.b, ctx()), { ok: false });
      assert.deepStrictEqual(reasons(strict.p, 'impersonation.start'), ['mfa_required']);
      const lax = await boot({ requireMfa: false });
      assert.ok((await lax.svc.start(await issue(lax.p, lax.a, aal1), lax.b, ctx())).ok);
    });

    it('requirePassword (default true) needs fresh auth or an inline re-authentication of the actor (D2, A13)', async () => {
      const { p, svc, a, b } = await boot();
      const admin = await issue(p, a);
      const stale = ctx(at(301 * SECOND));
      assert.deepStrictEqual(await svc.start(admin, b, stale), { ok: false });
      assert.deepStrictEqual(await svc.start(admin, b, stale, pw(ALICE.login, WRONG)), { ok: false });
      assert.deepStrictEqual(await svc.start(admin, b, stale, pw(BOB.login, BOB.password)), { ok: false });
      assert.deepStrictEqual(reasons(p, 'impersonation.start'), ['not_fresh', 'not_fresh', 'not_fresh']);
      assert.strictEqual(events(p, 'reauth').filter((e) => e.outcome === 'failure').length, 2);
      assert.ok((await svc.start(admin, b, stale, pw(ALICE.login, ALICE.password))).ok);
    });

    it('requirePassword false takes a stale session', async () => {
      const { p, svc, a, b } = await boot({ requirePassword: false });
      const admin = await issue(p, a);
      assert.ok((await svc.start(admin, b, ctx(at(3600 * SECOND)))).ok);
    });

    for (const [label, breakStore] of [
      ['the new session cannot be set up', (p: CoreParts) => sinon.stub(p.sessions, 'set').rejects(storeDown())],
      ['the old session cannot be revoked', revokeFails],
    ] as const) {
      it(`fails closed when ${label}: the new one is revoked, the old one stays`, async () => {
        const { p, svc, a, b } = await boot();
        const admin = await issue(p, a);
        breakStore(p, admin);
        assert.deepStrictEqual(await svc.start(admin, b, ctx()), { ok: false });
        assert.ok(await p.sessions.restore(admin.id));
        assert.strictEqual((await p.sessions.storage.storedKeys()).length, 1, 'no impersonation session is left');
        const [e] = events(p, 'impersonation.start');
        assert.deepStrictEqual([e.reason, e.data], ['session_error', { error: 'TypeError' }]);
      });
    }

    it('lets one of two parallel starts on one session through (M2)', async () => {
      const { p, svc, a, b } = await boot();
      const carol = p.identities.add({ login: 'carol@example.test' });
      const admin = await issue(p, a);
      const rs = await Promise.all([svc.start(admin, b, ctx()), svc.start(admin, carol, ctx())]);
      assert.strictEqual(rs.filter((r) => r.ok).length, 1);
      assert.strictEqual((await p.sessions.storage.storedKeys()).length, 1, 'one impersonation session, no actor session');
      assert.deepStrictEqual(reasons(p, 'impersonation.start').sort(), ['revoked', undefined]);
    });

    it('refuses when another process ends the actor session right before its own revoke', async () => {
      const { p, svc, a, b } = await boot();
      const admin = await issue(p, a);
      revokedElsewhere(p, admin);
      assert.deepStrictEqual(await svc.start(admin, b, ctx()), { ok: false });
      assert.deepStrictEqual(await p.sessions.storage.storedKeys(), [], 'no impersonation session is left');
      assert.deepStrictEqual(reasons(p, 'impersonation.start'), ['revoked']);
    });

    it('cannot renew the session lifetime of the original login by cycling start and stop (I1)', async () => {
      const { p, svc, a, b } = await boot({ requirePassword: false }, {}, { session: { expiration: { maxLifetime: 120 } } });
      let session = await issue(p, a);
      for (const m of [0, 25, 50, 75]) {
        const r = await svc.start(session, b, ctx(at(m * MINUTE)));
        assert.ok(r.ok, `start at ${m} min`);
        const back = await svc.stop(r.session, ctx(at((m + 20) * MINUTE)));
        assert.ok(back, `stop at ${m + 20} min`);
        session = back;
      }
      const r = await svc.start(session, b, ctx(at(100 * MINUTE)));
      assert.ok(r.ok);
      assert.strictEqual(await svc.stop(r.session, ctx(at(120 * MINUTE))), null, 'no new session once the login is maxLifetime old');
      assert.strictEqual(await p.sessions.restore(r.session.id), null);
      assert.strictEqual(reasons(p, 'impersonation.end').at(-1), 'session_lifetime');
      const late = await issue(p, a);
      assert.deepStrictEqual(await svc.start(late, b, ctx(at(120 * MINUTE))), { ok: false });
      assert.strictEqual(reasons(p, 'impersonation.start').at(-1), 'session_lifetime');
      assert.ok(await p.sessions.restore(late.id));
    });

    it('does not escape an endFor of the actor that runs while it starts (R2)', async () => {
      const booted = await boot();
      const { p, svc, a, b } = booted;
      const admin = await issue(p, a);
      endedWhileIssuing(booted, a);
      assert.deepStrictEqual(await svc.start(admin, b, ctx()), { ok: false });
      assert.deepStrictEqual(await p.sessions.storage.storedKeys(), [], 'no session of the actor or of its impersonation lives');
      assert.strictEqual(reasons(p, 'impersonation.start').at(-1), 'revoked');
    });
  });

  describe('stop', () => {
    it('issues a new session for the impersonator with the facts before the start and revokes the impersonation', async () => {
      const booted = await boot();
      const { p, svc, a, b } = booted;
      const { imp } = await started(booted);
      const back = await svc.stop(imp, ctx(at(5 * MINUTE)));
      assert.ok(back);
      assert.notStrictEqual(back.id, imp.id);
      assert.strictEqual(await p.sessions.restore(imp.id), null);
      const stored = await p.sessions.restore(back.id);
      assert.deepStrictEqual(stored?.identity, a);
      const { sessionHandle: _h, ...facts } = stored.facts;
      assert.deepStrictEqual(facts, ADMIN);
      const [e] = events(p, 'impersonation.end');
      assert.strictEqual(e.outcome, 'success');
      assert.deepStrictEqual(e.identity, b);
      assert.deepStrictEqual(e.actor, { type: 'user', id: a.id });
      assert.strictEqual(e.session, stored?.facts.sessionHandle);
    });

    it('answers null on a session that does not impersonate and leaves it alone', async () => {
      const { p, svc, a } = await boot();
      const own = await issue(p, a);
      const pending = await issue(p, a, {}, true);
      for (const s of [own, pending, { id: 'nope', state: 'active' } as SessionHandle, { id: '' } as SessionHandle]) {
        assert.strictEqual(await svc.stop(s, ctx()), null);
      }
      assert.ok(await p.sessions.restore(own.id));
      assert.deepStrictEqual(reasons(p, 'impersonation.end'), ['not_impersonating', 'not_active', 'not_active', 'not_active']);
    });

    it('gives no session to an impersonator who was banned meanwhile and ends the impersonation', async () => {
      const booted = await boot();
      const { p, svc, a } = booted;
      const { imp } = await started(booted);
      p.identities.setStatus(a, { banned: true });
      assert.strictEqual(await svc.stop(imp, ctx()), null);
      assert.strictEqual(await p.sessions.restore(imp.id), null);
      assert.deepStrictEqual(reasons(p, 'impersonation.end'), ['impersonator_banned']);
      assert.strictEqual((await p.sessions.storage.storedKeys()).length, 0);
    });

    it('treats an expired impersonation as over', async () => {
      const booted = await boot({ maxMinutes: 10 });
      const { p, svc } = booted;
      const { imp } = await started(booted);
      assert.strictEqual(await svc.stop(imp, ctx(at(10 * MINUTE))), null);
      assert.strictEqual(await p.sessions.restore(imp.id), null);
      assert.strictEqual(events(p, 'impersonation.expire').length, 1);
    });

    it('ends an impersonation whose start time is unreadable (M1)', async () => {
      const booted = await boot();
      const { p, svc } = booted;
      const { imp } = await started(booted);
      await p.sessions.set(imp, BLOCK, { startedAt: at(10 * 60 * MINUTE).toISOString() });
      assert.strictEqual(await svc.stop(imp, ctx(at(MINUTE))), null);
      assert.strictEqual(await p.sessions.restore(imp.id), null);
      assert.deepStrictEqual(reasons(p, 'impersonation.end'), ['invalid_block']);
    });

    it('fails closed when the impersonation session cannot be revoked: the new session is revoked (M3)', async () => {
      const booted = await boot();
      const { p, svc } = booted;
      const { imp } = await started(booted);
      revokeFails(p, imp);
      assert.strictEqual(await svc.stop(imp, ctx()), null);
      assert.ok(await p.sessions.restore(imp.id), 'the impersonation goes on');
      assert.strictEqual((await p.sessions.storage.storedKeys()).length, 1, 'no impersonator session is left');
      const e = events(p, 'impersonation.end').at(-1);
      assert.strictEqual(e?.reason, 'session_error');
      assert.deepStrictEqual(e?.data, { error: 'TypeError' });
    });

    it('lets one of two parallel stops through (M2)', async () => {
      const booted = await boot();
      const { p, svc } = booted;
      const { imp } = await started(booted);
      const rs = await Promise.all([svc.stop(imp, ctx()), svc.stop(imp, ctx())]);
      assert.strictEqual(rs.filter((r) => r !== null).length, 1);
      assert.strictEqual((await p.sessions.storage.storedKeys()).length, 1);
      assert.deepStrictEqual(reasons(p, 'impersonation.end').sort(), ['revoked', undefined]);
    });

    it('refuses when another process ends the impersonation session right before its own revoke', async () => {
      const booted = await boot();
      const { p, svc } = booted;
      const { imp } = await started(booted);
      revokedElsewhere(p, imp);
      assert.strictEqual(await svc.stop(imp, ctx()), null);
      assert.deepStrictEqual(await p.sessions.storage.storedKeys(), [], 'no impersonator session is left');
      assert.strictEqual(events(p, 'impersonation.end').at(-1)?.reason, 'revoked');
    });

    it('does not escape an endFor of the impersonator that runs while it stops (R2)', async () => {
      const booted = await boot();
      const { p, svc, a } = booted;
      const { imp } = await started(booted);
      endedWhileIssuing(booted, a);
      assert.strictEqual(await svc.stop(imp, ctx()), null);
      assert.deepStrictEqual(await p.sessions.storage.storedKeys(), [], 'no session of the impersonator lives');
      const e = events(p, 'impersonation.end').at(-1);
      assert.strictEqual(e?.outcome, 'failure');
      assert.strictEqual(e?.reason, 'revoked');
    });
  });

  /** The caller has the id of a session, or the session that an earlier step of the request already read. */
  const GIVEN: readonly (readonly [string, (p: CoreParts, h: SessionHandle) => Promise<SessionHandle | Session>, number])[] = [
    ['a session id, read once', (_p, h) => Promise.resolve(h), 1],
    [
      'a restored session, not read again',
      async (p, h) => {
        const session = await p.sessions.restore(h.id);
        assert.ok(session, 'the session restores');
        return session;
      },
      0,
    ],
  ];

  for (const [label, given, reads] of GIVEN) {
    describe(`principalOf with ${label}`, () => {
      /** An impersonation from T0 on, and what the caller has of it. */
      async function impersonated(...args: Parameters<typeof boot>) {
        const booted = await boot(...args);
        const { imp } = await started(booted);
        return { ...booted, imp, session: await given(booted.p, imp) };
      }

      /** The service gives no principal and ends the session, for this reason. */
      async function ends({ p, svc, imp }: { p: CoreParts; svc: AuthnImpersonationService; imp: SessionHandle }, session: SessionHandle | Session, now: Date, reason: string, type: AuthnEventType = 'impersonation.end') {
        assert.strictEqual(await svc.principalOf(session, ctx(now)), null);
        assert.strictEqual(await p.sessions.restore(imp.id), null, 'the session is revoked');
        assert.deepStrictEqual(reasons(p, type), [reason]);
      }

      it('resolves an ordinary session to its identity, with the status checked', async () => {
        const { p, svc, a } = await boot();
        const h = await issue(p, a);
        const handle = (await p.sessions.restore(h.id))?.facts.sessionHandle;
        const own = await given(p, h);
        const restore = sinon.spy(p.sessions, 'restore');
        const pr = await svc.principalOf(own, ctx());
        assert.strictEqual(restore.callCount, reads);
        assert.strictEqual(pr?.id, a.id);
        assert.ok(nonEmptyString(handle));
        assert.strictEqual(pr?.authn?.sessionHandle, handle);
        assert.strictEqual(pr?.authn?.impersonator, undefined);
        p.identities.setStatus(a, { banned: true });
        assert.strictEqual(await svc.principalOf(own, ctx()), null);
      });

      it('answers null for a pending session', async () => {
        const { p, svc, a } = await boot();
        const session = await given(p, await issue(p, a, {}, true));
        const restore = sinon.spy(p.sessions, 'restore');
        assert.strictEqual(await svc.principalOf(session, ctx()), null);
        assert.strictEqual(restore.callCount, reads);
      });

      it('ends the session stop handed back once the original login is maxLifetime old (R1)', async () => {
        const { p, svc, a, b } = await boot({ requirePassword: false }, {}, { session: { expiration: { maxLifetime: 120 } } });
        const r = await svc.start(await issue(p, a), b, ctx(at(100 * MINUTE)));
        assert.ok(r.ok);
        const back = await svc.stop(r.session, ctx(at(119 * MINUTE)));
        assert.ok(back);
        const session = await given(p, back);
        assert.strictEqual((await svc.principalOf(session, ctx(at(120 * MINUTE - 1))))?.id, a.id);
        await ends({ p, svc, imp: back }, session, at(120 * MINUTE), 'session_lifetime', 'session.expire');
        const [e] = events(p, 'session.expire');
        assert.deepStrictEqual(e.identity, a);
        assert.ok(nonEmptyString(e.session));
      });

      it('resolves an impersonation session to the target with authn.impersonator, the guard asked again', async () => {
        const { p, svc, a, b, session } = await impersonated();
        p.guard.calls.length = 0;
        const restore = sinon.spy(p.sessions, 'restore');
        const pr = await svc.principalOf(session, ctx(at(MINUTE)));
        assert.strictEqual(restore.callCount, reads);
        assert.strictEqual(pr?.id, b.id);
        assert.deepStrictEqual(pr?.authn?.impersonator, { type: 'user', id: a.id });
        assert.strictEqual(p.guard.calls.length, 1);
        assert.strictEqual(p.guard.calls[0].actor.id, a.id);
        assert.strictEqual(p.guard.calls[0].actor.authn?.impersonator, undefined);
      });

      it('ends the impersonation once maxMinutes have passed (SR-06)', async () => {
        const i = await impersonated({ maxMinutes: 60 });
        assert.strictEqual((await i.svc.principalOf(i.session, ctx(at(60 * MINUTE - 1))))?.id, i.b.id);
        await ends(i, i.session, at(60 * MINUTE), 'max_minutes', 'impersonation.expire');
        const [e] = events(i.p, 'impersonation.expire');
        assert.deepStrictEqual(e.identity, i.b);
        assert.deepStrictEqual(e.actor, { type: 'user', id: i.a.id });
      });

      it('takes the session authentication time as the start when the impersonation block is missing', async () => {
        const { p, svc, a, b } = await boot({ maxMinutes: 60 });
        const imp = await issue(p, b, { impersonator: { type: 'user', id: a.id } });
        const session = await given(p, imp);
        assert.strictEqual((await svc.principalOf(session, ctx(at(59 * MINUTE))))?.id, b.id);
        await ends({ p, svc, imp }, session, at(60 * MINUTE), 'max_minutes', 'impersonation.expire');
      });

      for (const [flag, name] of [
        [{ banned: true }, 'banned'],
        [{ deleted: true }, 'deleted'],
        [{ active: false }, 'inactive'],
      ] as const) {
        it(`ends the impersonation when the impersonator or the target is ${name} (SR-06)`, async () => {
          const byActor = await impersonated();
          byActor.p.identities.setStatus(byActor.a, flag);
          await ends(byActor, byActor.session, T0, `impersonator_${name}`);
          const byTarget = await impersonated();
          byTarget.p.identities.setStatus(byTarget.b, flag);
          await ends(byTarget, byTarget.session, T0, `target_${name}`);
        });
      }

      it('ends the impersonation when the guard refuses or throws now', async () => {
        const refused = await impersonated();
        await refused.p.guard.deny('forbidden');
        await ends(refused, refused.session, T0, 'forbidden');
        const failed = await impersonated();
        sinon.stub(failed.p.guard, 'allowed').rejects(new RangeError('authz down'));
        await ends(failed, failed.session, T0, 'guard_error');
      });

      it('tolerates 30 s of clock skew between instances on the start time', async () => {
        const booted = await boot();
        const { p, svc, b } = booted;
        const { imp } = await started(booted, at(30 * SECOND));
        assert.strictEqual((await svc.principalOf(await given(p, imp), ctx()))?.id, b.id, 'read on an instance 30 s behind');
        await p.sessions.set(imp, BLOCK, { startedAt: at(-30 * SECOND).toISOString() });
        assert.strictEqual((await svc.principalOf(await given(p, imp), ctx()))?.id, b.id, 'a start 30 s before the login');
        await p.sessions.set(imp, BLOCK, { startedAt: at(30 * SECOND + 1).toISOString() });
        await ends({ p, svc, imp }, await given(p, imp), T0, 'invalid_block');
      });

      it('rejects a start 1 s in the future when clockSkewSeconds is 0', async () => {
        const booted = await boot({ clockSkewSeconds: 0 });
        const { imp } = await started(booted, at(SECOND));
        await ends({ ...booted, imp }, await given(booted.p, imp), T0, 'invalid_block');
      });

      const startedAt = T0.toISOString();
      for (const [what, block] of [
        ['a start in the future', { startedAt: at(10 * 60 * MINUTE).toISOString() }],
        ['a start before the login', { startedAt: at(-MINUTE).toISOString() }],
        ['a start that is no date', { startedAt: 'soon' }],
        ['a start that is no string', { startedAt: 42 }],
        ['a block that is no object', 'started'],
        ['actor roles that are no list', { startedAt, actorRoles: 'user' }],
        ['an actor role that is no string', { startedAt, actorRoles: [42] }],
        ['an empty actor role', { startedAt, actorRoles: [''] }],
        ['more than one actor role', { startedAt, actorRoles: ['user', 'admin'] }],
        ['actor roles that are null', { startedAt, actorRoles: null }],
      ] as const) {
        it(`ends the impersonation on ${what}`, async () => {
          const i = await impersonated();
          await i.p.sessions.set(i.imp, BLOCK, block);
          await ends(i, await given(i.p, i.imp), at(MINUTE), 'invalid_block');
        });
      }

      it('ends the impersonation once the original login is maxLifetime old, 480 min by default (I1)', async () => {
        for (const [minutes, authn] of [
          [480, {}],
          [120, { session: { expiration: { maxLifetime: 120 } } }],
        ] as const) {
          const i = await impersonated({ maxMinutes: 1000 }, {}, authn);
          assert.strictEqual((await i.svc.principalOf(i.session, ctx(at(minutes * MINUTE - 1))))?.id, i.b.id);
          await ends(i, i.session, at(minutes * MINUTE), 'session_lifetime');
        }
      });

      it('rejects when a store fails, rather than answering for anyone', async () => {
        const { p, svc, session } = await impersonated();
        sinon.stub(p.identities, 'status').rejects(new RangeError('store down'));
        await assert.rejects(svc.principalOf(session, ctx()), RangeError);
      });
    });
  }

  it('principalOf answers null for an unknown or a malformed session', async () => {
    const { svc } = await boot();
    for (const s of [{ id: 'nope', state: 'active' } as SessionHandle, { id: '' } as SessionHandle]) assert.strictEqual(await svc.principalOf(s, ctx()), null);
  });

  describe('the actor role switch (D14)', () => {
    async function switched(b: Booted, role: unknown = 'user'): Promise<{ admin: SessionHandle; handle: string }> {
      const admin = await issue(b.p, b.a);
      await b.p.sessions.set(admin, ACTIVE_ROLE_KEY, role);
      const handle = (await b.p.sessions.restore(admin.id))!.facts.sessionHandle!;
      return { admin, handle };
    }

    /** Refuses an actor that carries a ceiling, as an authz guard refuses an admin narrowed to a lesser role. */
    const refuseCeilinged = (p: CoreParts) =>
      sinon
        .stub(p.guard, 'allowed')
        .callThrough()
        .withArgs(sinon.match((actor: { ceiling?: unknown }) => actor.ceiling !== undefined))
        .resolves({ ok: false, code: 'escalation' });

    it('activeRoleCeiling: none before a switch, the role after one, no role for a value no switch writes', () => {
      const withRole = (...raw: unknown[]) => new Session({ handle: { id: 'x', state: 'active' }, identity: { type: 'user', id: 'u' }, facts: { method: 'password', strategy: 'local', assurance: 'aal2', mfa: [], authenticatedAt: T0 }, data: raw.map((v) => [ACTIVE_ROLE_KEY, v] as const) });
      assert.strictEqual(activeRoleCeiling(withRole()), undefined);
      assert.strictEqual(activeRoleCeiling(withRole(null)), undefined);
      assert.deepStrictEqual(activeRoleCeiling(withRole('user')), { roles: ['user'] });
      for (const bad of ['', 42, ['admin'], { role: 'admin' }, true]) {
        assert.deepStrictEqual(activeRoleCeiling(withRole(bad)), { roles: [] }, JSON.stringify(bad));
      }
    });

    it('start: the guard judges the actor with its role switch ceiling and its session handle', async () => {
      const booted = await boot();
      const { p, svc, a, b } = booted;
      const { admin, handle } = await switched(booted);
      const r = await svc.start(admin, b, ctx());
      assert.ok(r.ok);
      const [call] = p.guard.calls;
      assert.strictEqual(call.actor.id, a.id);
      assert.deepStrictEqual(call.actor.ceiling, { roles: ['user'] });
      assert.strictEqual(call.actor.authn?.sessionHandle, handle);
      assert.strictEqual(call.actor.source, 'session');
      const stored = await p.sessions.restore(r.session.id);
      assert.strictEqual(stored?.data.has(ACTIVE_ROLE_KEY), false, 'the switch would narrow the target');
    });

    it('start: a plain-object restore result still narrows the actor', async () => {
      const booted = await boot();
      const { p, svc, b } = booted;
      const { admin } = await switched(booted);
      const restore = sinon.stub(p.sessions, 'restore');
      restore.callsFake(async (id) => {
        const s = await restore.wrappedMethod.call(p.sessions, id);
        return s ? ({ handle: s.handle, identity: s.identity, facts: s.facts, data: s.data } as unknown as Session) : null;
      });
      assert.ok((await svc.start(admin, b, ctx())).ok);
      assert.deepStrictEqual(p.guard.calls[0].actor.ceiling, { roles: ['user'] });
    });

    it('start: a guard that refuses the narrowed actor refuses the start; the same actor unswitched starts', async () => {
      const booted = await boot();
      const { p, svc, b } = booted;
      refuseCeilinged(p);
      const { admin } = await switched(booted);
      assert.deepStrictEqual(await svc.start(admin, b, ctx()), { ok: false });
      assert.ok(await p.sessions.restore(admin.id), 'the actor session stays');
      assert.deepStrictEqual(reasons(p, 'impersonation.start'), ['hook:escalation']);
      assert.ok((await svc.start(await issue(p, booted.a), b, ctx())).ok);
    });

    it('principalOf: every recheck judges the actor with the ceiling it had at start and the impersonation session handle', async () => {
      const booted = await boot();
      const { p, svc, a, b } = booted;
      const { admin } = await switched(booted);
      const r = await svc.start(admin, b, ctx());
      assert.ok(r.ok);
      const handle = (await p.sessions.restore(r.session.id))!.facts.sessionHandle;
      p.guard.calls.length = 0;
      for (const m of [1, 2]) {
        const pr = await svc.principalOf(r.session, ctx(at(m * MINUTE)));
        assert.strictEqual(pr?.id, b.id);
        assert.strictEqual(pr?.ceiling, undefined, 'the target is not narrowed');
      }
      assert.strictEqual(p.guard.calls.length, 2);
      for (const call of p.guard.calls) {
        assert.strictEqual(call.actor.id, a.id);
        assert.deepStrictEqual(call.actor.ceiling, { roles: ['user'] });
        assert.ok(nonEmptyString(handle));
        assert.strictEqual(call.actor.authn?.sessionHandle, handle);
        assert.strictEqual(call.actor.authn?.impersonator, undefined);
      }
      refuseCeilinged(p);
      assert.strictEqual(await svc.principalOf(r.session, ctx(at(3 * MINUTE))), null);
      assert.deepStrictEqual(reasons(p, 'impersonation.end'), ['escalation']);
    });

    it('stop: the actor session comes back with its role switch', async () => {
      const booted = await boot();
      const { p, svc, a, b } = booted;
      const { admin } = await switched(booted);
      const r = await svc.start(admin, b, ctx());
      assert.ok(r.ok);
      const back = await svc.stop(r.session, ctx(at(MINUTE)));
      assert.ok(back);
      const stored = await p.sessions.restore(back.id);
      assert.deepStrictEqual(stored?.identity, a);
      assert.strictEqual(stored?.data.get(ACTIVE_ROLE_KEY), 'user');
      assert.deepStrictEqual(activeRoleCeiling(stored), { roles: ['user'] });
      assert.strictEqual(events(p, 'impersonation.end').at(-1)?.outcome, 'success');
      p.guard.calls.length = 0;
      assert.ok((await svc.start(back, b, ctx(at(2 * MINUTE)))).ok, 'a later start');
      assert.deepStrictEqual(p.guard.calls[0].actor.ceiling, { roles: ['user'] }, 'is judged restricted again');
    });

    it('an actor without a role switch is unchanged: no ceiling, none in the block, none after stop', async () => {
      const booted = await boot();
      const { p, svc, b } = booted;
      const admin = await issue(p, booted.a);
      const r = await svc.start(admin, b, ctx());
      assert.ok(r.ok);
      assert.strictEqual(p.guard.calls[0].actor.ceiling, undefined);
      assert.deepStrictEqual(p.principals.calls.at(-1)?.extra, {});
      assert.strictEqual((await svc.principalOf(r.session, ctx()))?.id, b.id);
      assert.strictEqual(p.guard.calls[1].actor.ceiling, undefined);
      const back = await svc.stop(r.session, ctx());
      assert.ok(back);
      assert.strictEqual((await p.sessions.restore(back.id))?.data.has(ACTIVE_ROLE_KEY), false);
    });

    for (const bad of ['', 42, ['admin'], { role: 'admin' }]) {
      it(`a malformed stored switch ${JSON.stringify(bad)} narrows the actor to no role, through start, rechecks and stop`, async () => {
        const booted = await boot();
        const { p, svc, b } = booted;
        const { admin } = await switched(booted, bad);
        const r = await svc.start(admin, b, ctx());
        assert.ok(r.ok);
        assert.deepStrictEqual(p.guard.calls[0].actor.ceiling, { roles: [] });
        assert.ok(await svc.principalOf(r.session, ctx()));
        assert.deepStrictEqual(p.guard.calls[1].actor.ceiling, { roles: [] });
        const back = await svc.stop(r.session, ctx());
        assert.ok(back);
        assert.deepStrictEqual(activeRoleCeiling((await p.sessions.restore(back.id))!), { roles: [] });
      });
    }

    it('stop ends, with no new session, an impersonation whose block ceiling is unreadable', async () => {
      const booted = await boot();
      const { p, svc } = booted;
      const { admin } = await switched(booted);
      const r = await svc.start(admin, booted.b, ctx());
      assert.ok(r.ok);
      await p.sessions.set(r.session, BLOCK, { startedAt: T0.toISOString(), actorRoles: [42] });
      assert.strictEqual(await svc.stop(r.session, ctx()), null);
      assert.deepStrictEqual(await p.sessions.storage.storedKeys(), []);
      assert.deepStrictEqual(reasons(p, 'impersonation.end'), ['invalid_block']);
    });

    it('stop fails closed when the switch cannot be given back: the new session is revoked, the impersonation goes on', async () => {
      const booted = await boot();
      const { p, svc } = booted;
      const { admin } = await switched(booted);
      const r = await svc.start(admin, booted.b, ctx());
      assert.ok(r.ok);
      sinon.stub(p.sessions, 'set').callThrough().withArgs(sinon.match.any, ACTIVE_ROLE_KEY).rejects(storeDown());
      assert.strictEqual(await svc.stop(r.session, ctx()), null);
      assert.ok(await p.sessions.restore(r.session.id), 'the impersonation goes on');
      assert.strictEqual((await p.sessions.storage.storedKeys()).length, 1, 'no unrestricted actor session is left');
      const e = events(p, 'impersonation.end').at(-1);
      assert.strictEqual(e?.reason, 'session_error');
      assert.deepStrictEqual(e?.data, { error: 'TypeError' });
    });
  });

  describe('endFor', () => {
    it('revokes the impersonator sessions and the impersonations they started, not the target own sessions', async () => {
      const booted = await boot();
      const { p, svc, a, b } = booted;
      const { imp } = await started(booted);
      const second = await issue(p, a);
      const kept = await issue(p, a);
      const bobOwn = await issue(p, b);
      assert.strictEqual(await svc.endFor(a, { except: kept }), 2);
      assert.strictEqual(await p.sessions.restore(imp.id), null);
      assert.strictEqual(await p.sessions.restore(second.id), null);
      assert.ok(await p.sessions.restore(kept.id));
      assert.ok(await p.sessions.restore(bobOwn.id));
      assert.strictEqual(await svc.endFor(a), 1);
    });
  });

  describe('fresh auth on an impersonation session (M6)', () => {
    it('is never fresh, and no inline password makes it so', async () => {
      const booted = await boot();
      const { p } = booted;
      const { imp } = await started(booted);
      const stored = await p.sessions.restore(imp.id);
      assert.strictEqual(isFresh(stored!.facts, T0, 300), false);
      assert.strictEqual(isFresh({ authenticatedAt: T0 }, T0, 300), true);
      assert.strictEqual(stored!.facts.mfaAt?.getTime(), T0.getTime());
      assert.strictEqual(isMfaFresh(stored!.facts, T0, 300), false);
      const fresh = await p.child.resolve(FreshAuthCheck);
      const c = contextOf({ now: T0, purpose: 'reauth', session: imp });
      assert.strictEqual(await fresh.check(imp, c), false);
      assert.strictEqual(await fresh.check(imp, c, pw(ALICE.login, ALICE.password)), false);
      assert.strictEqual(await fresh.check(imp, c, pw(BOB.login, BOB.password)), false);
    });
  });

  describe('boot', () => {
    it('refuses a future start when authn.impersonation is replaced without clockSkewSeconds', async () => {
      const booted = await boot();
      const { imp } = await started(booted);
      await booted.p.sessions.set(imp, BLOCK, { startedAt: at(10 * 60 * MINUTE).toISOString() });
      booted.p.configuration.set('authn.impersonation', { requirePassword: true, requireMfa: true, maxMinutes: 60 });
      assert.strictEqual(await booted.svc.principalOf(imp, ctx(at(MINUTE))), null);
      assert.deepStrictEqual(reasons(booted.p, 'impersonation.end'), ['invalid_block']);
    });

    it('reads maxMinutes when it uses it, not at boot', async () => {
      const booted = await boot({ maxMinutes: 60 });
      const { p, svc } = booted;
      const { imp } = await started(booted);
      p.configuration.set('authn.impersonation.maxMinutes', 10);
      assert.strictEqual(await svc.principalOf(imp, ctx(at(10 * MINUTE))), null);
      assert.strictEqual(events(p, 'impersonation.expire').length, 1);
    });
  });
});
