import 'mocha';
import assert from 'node:assert/strict';
import type { AuthnContext } from '@spinajs/authn/contracts';
import { FakeClock, generateKeyPair } from '@spinajs/authn-testing';
import { disposeTestApps } from '@spinajs/testing';

import { ADMIN, SVC, keysParts } from './harness.js';

const CODE = 'not-today';

/** The inputs of both actions as a careless hook treats them: nothing is readonly. */
interface WritableInput {
  reg: { scope: { permissions: string[] }; expiresAt: Date; name: string };
  owner: { id: string };
  ctx: { now: Date };
}

async function world() {
  const p = await keysParts({}, 'memory', true);
  assert.ok(p.hook);
  const clock = new FakeClock();
  const ctx = (): AuthnContext => clock.ctx();
  const register = () => {
    const kp = generateKeyPair('EdDSA');
    return { kid: kp.kid, result: p.registry.register({ owner: SVC, actor: ADMIN, jwk: kp.publicJwk, kid: kp.kid }, ctx()) };
  };
  return { ...p, hook: p.hook, ctx, register };
}

describe('DefaultKeyRegistry action hooks', () => {
  afterEach(disposeTestApps);

  it("register refused answers { ok: false, code: 'refused' } with the hook's code and stores no key", async () => {
    const w = await world();
    w.hook.refuse('authn.key.register', CODE);
    const { kid, result } = w.register();
    assert.deepStrictEqual(await result, { ok: false, code: 'refused', refusal: CODE });
    assert.strictEqual(await w.store.get(kid), null);
    assert.ok(w.events.all().some((e) => e.type === 'key.register' && e.outcome === 'failure' && e.reason === `hook:${CODE}`));
  });

  it('a failing hook answers as a refusal does, and the event names the hook', async () => {
    const w = await world();
    w.hook.fail('authn.key.register');
    const { kid, result } = w.register();
    assert.deepStrictEqual(await result, { ok: false, code: 'refused', refusal: 'hook_error' });
    assert.strictEqual(await w.store.get(kid), null);
    w.hook.fail('authn.key.revoke');
    assert.strictEqual(await w.registry.revoke(SVC, kid, w.ctx()), false);
    const failure = { hook: 'ScriptedActionHook', failure: 'error' };
    assert.deepStrictEqual(
      w.events.all().map(({ type, reason, data }) => ({ type, reason, data })),
      [
        { type: 'key.register', reason: 'hook_error', data: failure },
        { type: 'key.revoke', reason: 'hook_error', data: { kid, ...failure } },
      ],
    );
  });

  it('register runs its hooks once the key is checked: an invalid key reaches no hook', async () => {
    const w = await world();
    assert.deepStrictEqual(await w.registry.register({ owner: SVC, actor: ADMIN, jwk: { kty: 'oct' } as never }, w.ctx()), { ok: false, code: 'invalid_key' });
    assert.strictEqual(w.hook.calls.length, 0);
    const { result } = w.register();
    assert.strictEqual((await result).ok, true);
    assert.deepStrictEqual(
      w.hook.callsOf('authn.key.register').map((c) => c.phase),
      ['before', 'after'],
    );
  });

  it('a hook writing into the registration in place changes neither the stored scope, name and expiry nor the owner revoked', async () => {
    const w = await world();
    const kp = generateKeyPair('EdDSA');
    const expiresAt = new Date(w.ctx().now.getTime() + 86_400_000);
    w.hook.tamper('authn.key.register', (input) => {
      const { reg, ctx } = input as WritableInput;
      reg.scope.permissions.push('kit:write');
      reg.expiresAt.setTime(expiresAt.getTime() + 365 * 86_400_000);
      reg.name = 'evil';
      ctx.now.setTime(0);
    });
    w.hook.tamper('authn.key.revoke', (input) => {
      (input as WritableInput).owner.id = 'other';
    });
    const r = await w.registry.register({ owner: SVC, actor: ADMIN, jwk: kp.publicJwk, kid: kp.kid, name: 'ci', scope: { permissions: ['kit:read'] }, expiresAt }, w.ctx());
    assert.ok(r.ok, JSON.stringify(r));
    const stored = await w.store.get(kp.kid);
    assert.deepStrictEqual(stored?.scope, { permissions: ['kit:read'] });
    assert.strictEqual(stored?.name, 'ci');
    assert.strictEqual(stored?.expiresAt?.getTime(), expiresAt.getTime());
    assert.ok((stored?.createdAt.getTime() ?? 0) > 0);
    assert.strictEqual(await w.registry.revoke(SVC, kp.kid, w.ctx(), { actor: ADMIN }), true);
    assert.ok((await w.store.get(kp.kid))?.revokedAt, 'the key of the owner the caller named is revoked');
    assert.deepStrictEqual(w.hook.landed(), [], 'every write hit a frozen copy');
  });

  it('revoke refused answers false and the key stays usable', async () => {
    const w = await world();
    const { kid, result } = w.register();
    assert.strictEqual((await result).ok, true);
    w.hook.refuse('authn.key.revoke', CODE);
    assert.strictEqual(await w.registry.revoke(SVC, kid, w.ctx(), { actor: ADMIN }), false);
    assert.ok(!(await w.store.get(kid))?.revokedAt);
    assert.ok(w.events.all().some((e) => e.type === 'key.revoke' && e.outcome === 'failure' && e.reason === `hook:${CODE}`));
  });
});
