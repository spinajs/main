import assert from 'node:assert/strict';
import 'mocha';
import sinon from 'sinon';
import { ALICE, BOB, IP_A, pw } from '@spinajs/authn-testing';
import type { ActionHook } from '@spinajs/hooks';
import { RecordingActionHook, mutatingHook, refusingHook } from '@spinajs/hooks/testing';
import { LogLevel } from '@spinajs/log-common';

import { AccountLinkService, AuthnImpersonationService } from '../../src/index.js';
import type { AuthnContext, AuthnFacts, ExternalSubject, SessionHandle } from '../../src/index.js';
import type { CoreParts } from '../behaviour/harness.js';
import { useRecordedLog } from '../support/recorded-log.js';
import { aliceSession, callKeys, ctx, INVALID, pendingAlice, reasonsOf, seed, verifyCalls } from '../support/core-app.js';
import { useHooked } from './hooked.js';

const SECOND = 1000;
const T0 = new Date('2026-10-03T10:00:00Z');
const at = (ms: number) => new Date(T0.getTime() + ms);
const G1: ExternalSubject = { provider: 'kit-g', subject: 'g-alice' };

describe('action hooks: authn flows', function () {
  this.timeout(30000);

  const boot = useHooked();

  describe('authn.mfa.verify', () => {
    it('a refusal gives the same result as a wrong code: counted, still pending, audited hook:<code>', async () => {
      const p = await boot([refusingHook('authn.mfa.verify', 'kit-mfa-locked')]);
      const { a, pending } = await pendingAlice(p);
      const refused = await p.service.completeMfa(pending, p.step.name, p.step.nextCode(a), ctx());
      assert.deepStrictEqual(refused, INVALID, 'the answer of a wrong code');
      assert.strictEqual(p.step.verifyCalls.length, 0, 'the step verifies nothing');
      assert.strictEqual(callKeys(p.attempts, 'mfa').length, 1, 'the attempt counts, as a wrong code does');
      assert.strictEqual(callKeys(p.succeeds, 'mfa').length, 0);
      assert.strictEqual((await p.sessions.restore(pending.id))?.handle.state, 'pending');
      assert.deepStrictEqual(reasonsOf(p, 'mfa.verify'), ['hook:kit-mfa-locked']);
    });

    it('runs before and after once with the pending session, the step and the context', async () => {
      const recorder = new RecordingActionHook(['authn.mfa.verify']);
      const p = await boot([recorder]);
      const { a, pending } = await pendingAlice(p);
      const c = ctx();
      const done = await p.service.completeMfa(pending, p.step.name, p.step.nextCode(a), c);
      assert.strictEqual(done.status, 'success');
      assert.deepStrictEqual(
        recorder.calls.map((x) => x.phase),
        ['before', 'after'],
      );
      const input = recorder.calls[0].input as Record<string, unknown>;
      assert.deepStrictEqual(Object.keys(input).sort(), ['ctx', 'pending', 'response', 'step']);
      assert.deepStrictEqual(input.pending, pending);
      assert.strictEqual(input.step, p.step.name);
      assert.deepStrictEqual(recorder.calls[1].output, done);
    });

    it('malformed input is refused before the hook runs: counted, audited malformed', async () => {
      const recorder = new RecordingActionHook(['authn.mfa.verify']);
      const p = await boot([recorder]);
      const { pending } = await pendingAlice(p);
      assert.deepStrictEqual(await p.service.completeMfa(pending, 's'.repeat(65), '123456', ctx()), INVALID);
      assert.deepStrictEqual(await p.service.completeMfa(pending, p.step.name, 'x'.repeat(65537), ctx()), INVALID);
      assert.strictEqual(recorder.calls.length, 0, 'the hook never sees malformed input');
      assert.strictEqual(callKeys(p.attempts, 'mfa').length, 2);
      assert.deepStrictEqual(reasonsOf(p, 'mfa.verify'), ['malformed', 'malformed']);
    });

    it('a changed response does not reach the step', async () => {
      const p = await boot([mutatingHook('authn.mfa.verify', { response: 'wrong-code-123' })]);
      const { a, pending } = await pendingAlice(p);
      const code = p.step.nextCode(a);
      assert.strictEqual((await p.service.completeMfa(pending, p.step.name, code, ctx())).status, 'success');
      assert.deepStrictEqual(
        p.step.verifyCalls.map((c) => c.response),
        [code],
      );
    });
  });

  describe('authn.reauth', () => {
    it('a refusal returns false and audits reauth with hook:<code>, verifying nothing', async () => {
      const p = await boot([refusingHook('authn.reauth', 'kit-reauth-off')]);
      const { session } = await aliceSession(p);
      const before = verifyCalls(p);
      assert.strictEqual(await p.service.reauthenticate(session, pw(ALICE.login, ALICE.password), ctx({ purpose: 'reauth', session })), false);
      assert.strictEqual(verifyCalls(p), before);
      assert.deepStrictEqual(reasonsOf(p, 'reauth'), ['hook:kit-reauth-off']);
    });

    it('changed credentials do not reach the strategy', async () => {
      const p = await boot([mutatingHook('authn.reauth', { credentials: pw(ALICE.login, ALICE.password) })]);
      const { session } = await aliceSession(p);
      assert.strictEqual(await p.service.reauthenticate(session, pw(ALICE.login, 'Wrong-Pass-9876'), ctx({ purpose: 'reauth', session })), false);
    });
  });

  describe('authn.session.stepUp', () => {
    it('a refusal gives the same failure as a wrong code, and no reissue happens', async () => {
      const p = await boot([refusingHook('authn.session.stepUp', 'kit-no-step-up')]);
      const { a, session } = await aliceSession(p);
      p.step.enrol(a);
      const reissue = sinon.spy(p.sessions, 'reissue');
      const refused = await p.service.stepUp(session, p.step.name, p.step.nextCode(a), ctx());
      assert.deepStrictEqual(refused, INVALID, 'the answer of a wrong code');
      assert.strictEqual(reissue.callCount, 0, 'no reissue');
      assert.strictEqual(p.step.verifyCalls.length, 0, 'the step verifies nothing');
      assert.strictEqual((await p.sessions.restore(session.id))?.facts.assurance, 'aal1', 'the session is unchanged');
      assert.deepStrictEqual(reasonsOf(p, 'mfa.verify'), ['hook:kit-no-step-up']);
    });

    it('malformed input is refused before the hook runs', async () => {
      const recorder = new RecordingActionHook(['authn.session.stepUp']);
      const p = await boot([recorder]);
      const { a, session } = await aliceSession(p);
      p.step.enrol(a);
      assert.deepStrictEqual(await p.service.stepUp(session, p.step.name, 'x'.repeat(65537), ctx()), INVALID);
      assert.strictEqual(recorder.calls.length, 0, 'the hook never sees malformed input');
      assert.deepStrictEqual(reasonsOf(p, 'mfa.verify'), ['malformed']);
    });

    it('runs before and after once around a step-up', async () => {
      const recorder = new RecordingActionHook(['authn.session.stepUp']);
      const p = await boot([recorder]);
      const { a, session } = await aliceSession(p);
      p.step.enrol(a);
      const r = await p.service.stepUp(session, p.step.name, p.step.nextCode(a), ctx());
      assert.strictEqual(r.status, 'success');
      assert.deepStrictEqual(
        recorder.calls.map((x) => x.phase),
        ['before', 'after'],
      );
      assert.deepStrictEqual(Object.keys(recorder.calls[0].input as object).sort(), ['ctx', 'response', 'session', 'step']);
    });
  });

  describe('impersonation', () => {
    const logged = useRecordedLog();
    const ADMIN: AuthnFacts = { method: 'password', strategy: 'local', assurance: 'aal2', mfa: ['fake'], authenticatedAt: T0 };
    const ictx = (now: Date = at(10 * SECOND)): AuthnContext => ({ now, ip: IP_A, purpose: 'login' });

    async function bootImpersonation(hooks: readonly ActionHook[]) {
      const p = await boot(hooks, { raw: { authn: { freshAuth: { maxAgeSeconds: 300 } } } });
      const a = await seed(p);
      const b = await seed(p, BOB);
      const admin = await p.sessions.issue(a, ADMIN);
      return { p, a, b, admin, svc: await p.child.resolve(AuthnImpersonationService) };
    }

    it('authn.impersonation.start: the input is the session, the target, the actor as the guard judges it and the context', async () => {
      const recorder = new RecordingActionHook(['authn.impersonation.start']);
      const { a, b, admin, svc } = await bootImpersonation([recorder]);
      const r = await svc.start(admin, b, ictx());
      assert.ok(r.ok);
      assert.deepStrictEqual(
        recorder.calls.map((x) => x.phase),
        ['before', 'after'],
      );
      const input = recorder.calls[0].input as Record<string, unknown>;
      assert.deepStrictEqual(Object.keys(input).sort(), ['actor', 'ctx', 'session', 'target']);
      assert.deepStrictEqual(input.target, b);
      assert.strictEqual((input.actor as { id: string }).id, a.id);
    });

    it('authn.impersonation.stop: a refusing hook is logged and the impersonation still ends', async () => {
      const { p, a, b, admin, svc } = await bootImpersonation([refusingHook('authn.impersonation.stop', 'kit-stay')]);
      const started = await svc.start(admin, b, ictx());
      assert.ok(started.ok);
      const own = await svc.stop(started.session, ictx(at(20 * SECOND)));
      assert.ok(own, 'the impersonator gets its own session back');
      assert.deepStrictEqual((await p.sessions.restore(own.id))?.identity, a);
      assert.strictEqual(await p.sessions.restore(started.session.id), null, 'the impersonation session is gone');
      assert.ok(p.events.ofType('impersonation.end').some((e) => e.outcome === 'success'));
      assert.ok(logged('hooks').some((e) => e.Level === LogLevel.Warn && e.Variables.message.includes('authn.impersonation.stop')));
    });
  });

  describe('account linking', () => {
    const lctx = (session: SessionHandle, now: Date = new Date()): AuthnContext => ({ now, session, ip: IP_A, purpose: 'link' });

    function spyLinks(p: CoreParts) {
      return ['find', 'list', 'link', 'unlink'].map((m) => sinon.spy(p.links, m as 'find'));
    }

    it('authn.link: a refusal returns { ok: false } and never touches the IdentityLinkStore', async () => {
      const p = await boot([refusingHook('authn.link', 'kit-no-link')]);
      const { session } = await aliceSession(p);
      const svc = await p.child.resolve(AccountLinkService);
      const spies = spyLinks(p);
      assert.deepStrictEqual(await svc.link(session, G1, lctx(session)), { ok: false });
      for (const s of spies) assert.strictEqual(s.callCount, 0);
      assert.strictEqual(p.links.links.length, 0);
      assert.deepStrictEqual(reasonsOf(p, 'identity.link'), ['hook:kit-no-link']);
    });

    it('authn.unlink: a refusal returns { ok: false } and never touches the IdentityLinkStore', async () => {
      const p = await boot([refusingHook('authn.unlink', 'kit-no-unlink')]);
      const { a, session } = await aliceSession(p);
      const link = await p.links.link(a, G1);
      const svc = await p.child.resolve(AccountLinkService);
      const spies = spyLinks(p);
      assert.deepStrictEqual(await svc.unlink(session, link.id, lctx(session)), { ok: false });
      for (const s of spies) assert.strictEqual(s.callCount, 0);
      assert.strictEqual(p.links.links.length, 1);
      assert.deepStrictEqual(reasonsOf(p, 'identity.unlink'), ['hook:kit-no-unlink']);
    });

    it('authn.link and authn.unlink run before and after once each', async () => {
      const recorder = new RecordingActionHook(['authn.link', 'authn.unlink']);
      const p = await boot([recorder]);
      const { session } = await aliceSession(p);
      const svc = await p.child.resolve(AccountLinkService);
      const r = await svc.link(session, G1, lctx(session));
      assert.ok(r.ok);
      assert.deepStrictEqual((await svc.unlink(session, r.link.id, lctx(session))).ok, true);
      assert.deepStrictEqual(
        recorder.calls.map((x) => `${x.phase} ${x.action}`),
        ['before authn.link', 'after authn.link', 'before authn.unlink', 'after authn.unlink'],
      );
      assert.deepStrictEqual(Object.keys(recorder.calls[0].input as object).sort(), ['ctx', 'external', 'session']);
      assert.deepStrictEqual(Object.keys(recorder.calls[2].input as object).sort(), ['ctx', 'linkId', 'session']);
    });
  });
});
