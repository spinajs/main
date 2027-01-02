import assert from 'node:assert/strict';
import 'mocha';
import sinon from 'sinon';
import { FakeStrategy, KIT_ATTRIBUTES, RecordingPrincipalFactory } from '@spinajs/authn-testing';
import { ActionHook, DefaultHooks } from '@spinajs/hooks';
import type { ActionName, ActionPattern, BeforeContext } from '@spinajs/hooks';
import { RecordingActionHook, mutatingHook, refusingHook } from '@spinajs/hooks/testing';

import { PrincipalFactory } from '../../src/index.js';
import type { AuthenticationResult, Credentials, ExternalSubject, IdentityRef, SessionHandle } from '../../src/index.js';
import { bind } from '../behaviour/harness.js';
import type { StrategySpec } from '../behaviour/harness.js';
import { ALICE, BOB, INVALID, IP, OTHER_IP, countOf, ctx, failuresOf, keysOf, login, pw, reasonsOf, seed, success, useHooked, verifyCalls } from './hooked.js';

/** A before hook that throws something other than a refusal. */
class ThrowingHook extends ActionHook {
  constructor(readonly actions: readonly ActionPattern[]) {
    super();
  }

  before(): void {
    throw new RangeError('group sync down');
  }
}

/** A before hook that runs `change` on the input. */
class ChangingHook extends ActionHook {
  constructor(
    readonly actions: readonly ActionPattern[],
    private readonly change: (ctx: BeforeContext<ActionName>) => void,
  ) {
    super();
  }

  before(ctx: BeforeContext<ActionName>): void {
    this.change(ctx);
  }
}

describe('action hooks: authn.login and authn.login.identified', function () {
  this.timeout(30000);

  const boot = useHooked();

  describe('authn.login', () => {
    it('a refusal answers invalid_credentials, audits the login with hook:<code>, and neither counts nor verifies', async () => {
      const p = await boot([refusingHook('authn.login', 'kit-closed')]);
      await seed(p);
      assert.deepStrictEqual(await login(p), INVALID);
      assert.deepStrictEqual(reasonsOf(p, 'login'), ['hook:kit-closed']);
      assert.strictEqual(p.attempts.callCount, 0, 'the throttle counts nothing');
      assert.strictEqual(verifyCalls(p), 0, 'no strategy verifies');
      assert.deepStrictEqual(await p.sessions.storage.storedKeys(), []);
    });

    it('a hook that throws answers invalid_credentials and audits hook_error', async () => {
      const p = await boot([new ThrowingHook(['authn.login'])]);
      await seed(p);
      assert.deepStrictEqual(await login(p), INVALID);
      assert.deepStrictEqual(reasonsOf(p, 'login'), ['hook_error']);
      assert.strictEqual(verifyCalls(p), 0);
    });

    it('a hook that lower-cases credentials.login makes the strategy see the new value', async () => {
      const lower = new ChangingHook(['authn.login'], (c) => {
        const input = c.input as { credentials: Credentials };
        input.credentials = { ...input.credentials, login: String((input.credentials as { login: string }).login).toLowerCase() };
      });
      const p = await boot([lower]);
      const a = await seed(p);
      const r = success(await p.service.authenticate(pw(ALICE.login.toUpperCase(), ALICE.password), ctx()));
      assert.deepStrictEqual(r.identity, a);
      const local = p.strategies.find((s) => s.name === 'local')!.instance as FakeStrategy;
      assert.deepStrictEqual(
        local.verifyCalls.map((c) => (c as { login: string }).login),
        [ALICE.login],
      );
    });

    it('a hook that assigns ctx changes nothing', async () => {
      const p = await boot([mutatingHook('authn.login', { ctx: { now: new Date(0), ip: OTHER_IP, purpose: 'request' } })]);
      await seed(p);
      success(await login(p));
      assert.strictEqual(countOf(p.attempts, 'login'), 1);
      assert.ok(keysOf(p).includes(`ip=${IP}`) && !keysOf(p).some((k) => k.includes(OTHER_IP)), keysOf(p).join());
      assert.ok(p.events.all().length > 0);
      for (const e of p.events.all()) assert.strictEqual(e.ip, IP, JSON.stringify(e));
      assert.ok(await p.sessions.storage.storedKeys().then((k) => k.length === 1), 'still an interactive login with a session');
    });

    it('the input carries the credentials and the context, never an identity', async () => {
      const recorder = new RecordingActionHook(['authn.login']);
      const p = await boot([recorder]);
      await seed(p);
      success(await login(p));
      assert.deepStrictEqual(
        recorder.calls.map((c) => c.phase),
        ['before', 'after'],
      );
      const input = recorder.calls[0].input as Record<string, unknown>;
      assert.deepStrictEqual(Object.keys(input).sort(), ['credentials', 'ctx']);
      assert.ok(!('identity' in input));
      assert.strictEqual((recorder.calls[1].output as AuthenticationResult).status, 'success');
    });
  });

  describe('authn.login.identified', () => {
    const SUBJECT: ExternalSubject = { provider: 'kit-idp', subject: 'sub-1', email: ALICE.login, emailVerified: true };
    const external = { kind: 'external', provider: 'kit-idp', payload: { subject: 'sub-1' } } as Credentials;

    it('runs once for a password login, with the identity, strategy local, method password and no external', async () => {
      const recorder = new RecordingActionHook(['authn.login.identified']);
      const p = await boot([recorder]);
      const a = await seed(p);
      success(await login(p));
      assert.deepStrictEqual(
        recorder.calls.map((c) => c.phase),
        ['before', 'after'],
      );
      const input = recorder.calls[0].input as Record<string, unknown>;
      assert.deepStrictEqual(input.identity, a);
      assert.strictEqual(input.strategy, 'local');
      assert.strictEqual(input.method, 'password');
      assert.ok(!('external' in input) || input.external === undefined, 'no external for a password login');
      assert.deepStrictEqual(input.attributes, {});
    });

    it('runs for an OIDC subject with external set', async () => {
      const recorder = new RecordingActionHook(['authn.login.identified']);
      const p = await boot([recorder]);
      const a = await seed(p);
      await p.links.link(a, SUBJECT);
      p.externalSubjects.set('sub-1', SUBJECT);
      success(await p.service.authenticate(external, ctx()));
      const befores = recorder.calls.filter((c) => c.phase === 'before');
      assert.strictEqual(befores.length, 1);
      const input = befores[0].input as Record<string, unknown>;
      assert.deepStrictEqual(input.identity, a);
      assert.strictEqual(input.strategy, 'fake-idp');
      assert.strictEqual(input.method, 'oidc');
      assert.deepStrictEqual(input.external, SUBJECT);
    });

    it('never runs for a token or key strategy', async () => {
      const OWNER: IdentityRef = { type: 'user', id: 'owner-1' };
      const tok = new FakeStrategy({ name: 'tok', kinds: ['bearer'], interactive: false, keys: () => [], verify: () => ({ ok: true, identity: OWNER, method: 'token' }) });
      const keys = new FakeStrategy({ name: 'keys', kinds: ['jws-assertion'], interactive: false, keys: () => [], verify: () => ({ ok: true, identity: OWNER, method: 'jws' }) });
      const strategies: StrategySpec[] = [tok, keys].map((s) => ({ name: s.name, service: `Svc_${s.name}`, instance: s, listed: true }));
      const recorder = new RecordingActionHook(['authn.login.identified']);
      const p = await boot([recorder], { strategies });
      p.identities.add({ id: OWNER.id, login: 'owner@example.test' });
      for (const purpose of ['request', 'login'] as const) {
        success(await p.service.authenticate({ kind: 'bearer', token: 't' }, ctx({ purpose })));
        success(await p.service.authenticate({ kind: 'jws-assertion', jws: 'x' }, ctx({ purpose })));
      }
      assert.deepStrictEqual(recorder.calls, []);
    });

    it('a refusal answers invalid_credentials after the throttle counted, issues no session, and audits hook:<code>', async () => {
      const p = await boot([refusingHook('authn.login.identified', 'kit-banned-group')]);
      const a = await seed(p);
      assert.deepStrictEqual(await login(p), INVALID);
      assert.strictEqual(countOf(p.attempts, 'login'), 1, 'the attempt is counted');
      assert.strictEqual(p.succeeds.callCount, 0, 'and not given back');
      assert.deepStrictEqual(await p.sessions.storage.storedKeys(), [], 'no session');
      const refused = failuresOf(p, 'login');
      assert.strictEqual(refused.length, 1);
      assert.deepStrictEqual({ reason: refused[0].reason, strategy: refused[0].strategy, identity: refused[0].identity }, { reason: 'hook:kit-banned-group', strategy: 'local', identity: a });
      assert.ok(!p.events.all().some((e) => e.outcome === 'success'));
    });

    it('a refusal of an MFA login issues no pending session either', async () => {
      const p = await boot([refusingHook('authn.login.identified', 'kit-no')]);
      const a = await seed(p);
      p.step.enrol(a);
      assert.deepStrictEqual(await login(p), INVALID);
      assert.deepStrictEqual(await p.sessions.storage.storedKeys(), []);
      assert.ok(!p.events.all().some((e) => e.type === 'mfa.challenge'));
    });

    it('a thrown error answers the same and audits hook_error', async () => {
      const p = await boot([new ThrowingHook(['authn.login.identified'])]);
      const a = await seed(p);
      assert.deepStrictEqual(await login(p), INVALID);
      assert.deepStrictEqual(await p.sessions.storage.storedKeys(), []);
      assert.deepStrictEqual(
        failuresOf(p, 'login').map((e) => [e.reason, e.identity]),
        [['hook_error', a]],
      );
      assert.ok(!JSON.stringify(p.events.all()).includes('group sync down'), 'the error message stays out of the audit');
    });

    it('a refused external login creates no link by verified email', async () => {
      const p = await boot([refusingHook('authn.login.identified', 'kit-no')], { raw: { authn: { linking: { byVerifiedEmail: true } } } });
      await seed(p);
      p.externalSubjects.set('sub-1', SUBJECT);
      assert.deepStrictEqual(await p.service.authenticate(external, ctx()), INVALID);
      assert.strictEqual(p.links.links.length, 0);
      assert.ok(!p.events.all().some((e) => e.type === 'identity.link'));
    });

    it('a changed attributes key reaches principalOf extra.attributes, and a PrincipalAttributeProvider key still wins', async () => {
      const principals = new RecordingPrincipalFactory({ derive: () => ({ tier: 'provider' }) });
      const enrich = new ChangingHook(['authn.login.identified'], (c) => {
        const input = c.input as { attributes: Readonly<Record<string, unknown>> };
        input.attributes = { ...input.attributes, team: 'hook', tier: 'hook' };
      });
      const p = await boot([enrich], { omit: ['PrincipalFactory'], register: (c) => bind(c, PrincipalFactory, 'KitDerivingPrincipals', principals) });
      const a = await seed(p);
      const r = success(await p.service.authenticate({ kind: 'kit-attributed-login', id: a }, ctx()));
      assert.deepStrictEqual(r.attributes, { ...KIT_ATTRIBUTES, team: 'hook', tier: 'hook' });
      const principal = await p.service.principalOf(r);
      assert.deepStrictEqual(principals.calls[principals.calls.length - 1].extra.attributes, { ...KIT_ATTRIBUTES, team: 'hook', tier: 'hook' });
      assert.deepStrictEqual(principal.attributes, { ...KIT_ATTRIBUTES, team: 'hook', tier: 'provider' });
    });

    it('a password login without strategy attributes keeps answering none unless a hook adds some', async () => {
      const p = await boot([new RecordingActionHook(['authn.login.identified'])]);
      await seed(p);
      const r = success(await login(p));
      assert.strictEqual(r.attributes, undefined);
    });

    it('a changed identity is dropped', async () => {
      const bob: IdentityRef = { type: 'user', id: 'bob-1' };
      const p = await boot([mutatingHook('authn.login.identified', { identity: bob, strategy: 'other', method: 'other' })]);
      p.identities.add({ id: bob.id, login: BOB.login });
      const a = await seed(p);
      const r = success(await login(p));
      assert.deepStrictEqual(r.identity, a);
      assert.strictEqual(r.facts.strategy, 'local');
      assert.strictEqual(r.facts.method, 'password');
      assert.deepStrictEqual((await p.sessions.restore(r.session!.id))?.identity, a);
    });
  });

  describe('zero cost', () => {
    for (const [action, title] of [
      ['authn.mfa.verify', 'completeMfa'],
      ['authn.session.stepUp', 'stepUp'],
    ] as const) {
      it(`with no hook registered, ${title} builds no hook context either`, async () => {
        const p = await boot([]);
        const a = await seed(p);
        const createContext = sinon.spy(DefaultHooks.prototype as unknown as { createContext: () => unknown }, 'createContext');
        if (action === 'authn.mfa.verify') {
          p.step.enrol(a);
          const r = await login(p);
          assert.strictEqual(r.status, 'mfa_required');
          success(await p.service.completeMfa((r as { pending: SessionHandle }).pending, p.step.name, p.step.nextCode(a), ctx()));
        } else {
          const r = success(await login(p));
          p.step.enrol(a);
          success(await p.service.stepUp(r.session!, p.step.name, p.step.nextCode(a), ctx()));
        }
        assert.strictEqual(createContext.callCount, 0);
      });
    }

    it('a per-request credential runs no action at all', async () => {
      const recorder = new RecordingActionHook();
      const p = await boot([recorder]);
      const a = await seed(p);
      p.tokens.set('kit-token', a);
      success(await p.service.authenticate({ kind: 'bearer', token: 'kit-token' }, ctx({ purpose: 'request' })));
      assert.deepStrictEqual(recorder.calls, []);
    });
  });
});
