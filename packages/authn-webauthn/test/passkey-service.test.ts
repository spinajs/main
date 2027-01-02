import 'mocha';
import assert from 'node:assert/strict';
import { AuthenticationStrategy, AuthnEventListener, IdentityStore, MfaStep, PasskeyChallengesFull, PasskeyService } from '@spinajs/authn/contracts';
import type { AuthnContext } from '@spinajs/authn/contracts';
import { FakeClock, RecordingEventListener } from '@spinajs/authn-testing';
import type { SoftAuthenticator } from '@spinajs/authn-testing';
import type { IContainer } from '@spinajs/di';
import { createTestApp } from '@spinajs/testing';
import type { TestApp } from '@spinajs/testing';

import { WebAuthnChallengeStore } from '../src/challenge.js';
import { WebAuthnCredentialStore } from '../src/contracts.js';
import type { WebAuthnOptions } from '../src/options.js';
import '../src/service/index.js';
import '../src/step/index.js';
import '../src/strategy/index.js';
import { webauthnApp } from './support/app.js';
import { ALICE, BOB, EVIL_ORIGIN, ORIGIN, RP_ID, START, authenticator, webauthnOptions } from './support/fixtures.js';
import type { CreationOptions } from './support/fixtures.js';

describe('WebAuthnPasskeyService', function () {
  this.timeout(30000);
  let app: TestApp;
  let clock: FakeClock;
  let events: RecordingEventListener;
  let service: PasskeyService;
  let key: SoftAuthenticator;

  const ctx = (over: Partial<AuthnContext> = {}): AuthnContext => clock.ctx({ purpose: 'request', ...over });

  async function start(over: Partial<WebAuthnOptions> = {}, register?: (container: IContainer) => void): Promise<void> {
    app = await webauthnApp(over, (container) => {
      container.register(() => events).as(AuthnEventListener);
      register?.(container);
    });
    service = await app.resolve(PasskeyService);
  }

  async function restart(...args: Parameters<typeof start>): Promise<void> {
    await app.dispose();
    await start(...args);
  }

  async function register(origin = ORIGIN, name?: string) {
    const { challengeId, options } = await service.registrationOptions(ALICE, ctx());
    return service.register(ALICE, { challengeId, response: key.create(options as CreationOptions, origin), ...(name !== undefined ? { name } : {}) }, ctx());
  }

  beforeEach(async () => {
    events = new RecordingEventListener();
    await start();
    clock = new FakeClock(START);
    clock.install();
    key = authenticator('alice');
  });

  afterEach(async () => {
    clock.uninstall();
    await app.dispose();
  });

  it('refuses a login challenge once authn.webauthn.challenges.maxRows are stored, and still serves registration', async () => {
    await restart({ challenges: { maxRows: 2 } });
    await service.challenge(ctx());
    await service.challenge(ctx());
    await assert.rejects(service.challenge(ctx()), PasskeyChallengesFull);
    await assert.rejects(service.challenge(ctx(), ALICE), PasskeyChallengesFull);
    assert.ok((await service.registrationOptions(ALICE, ctx())).challengeId);
  });

  it('without authn.webauthn.origins no ceremony starts, and the error names the setting', async () => {
    await restart({ origins: [] });
    await assert.rejects(service.registrationOptions(ALICE, ctx()), /authn\.webauthn\.origins/);
    await assert.rejects(service.challenge(ctx()), /authn\.webauthn\.origins/);
  });

  it('without the stores the app starts, no identity is enrolled and each ceremony names the import that registers them', async () => {
    const bare = await createTestApp({
      config: { authn: { webauthn: webauthnOptions() } },
      // Another test file of the process may have imported the ORM stores, which registers them in the root container.
      register: (container) => {
        for (const store of [WebAuthnCredentialStore.name, WebAuthnChallengeStore.name]) for (const type of [...(container.getRegisteredTypes(store) ?? [])]) container.unregister(store, type);
      },
    });
    try {
      const passkeys = await bare.resolve(PasskeyService);
      await assert.rejects(passkeys.challenge(ctx()), /@spinajs\/authn-webauthn\/db/);
      await assert.rejects(passkeys.registrationOptions(ALICE, ctx()), /@spinajs\/authn-webauthn\/db/);
      await assert.rejects(passkeys.list(ALICE), /@spinajs\/authn-webauthn\/db/);
      assert.strictEqual(await (await bare.resolve(MfaStep)).enrolled(ALICE), false);
    } finally {
      await bare.dispose();
    }
  });

  it('draws a fresh 128-bit id and 256-bit challenge each time', async () => {
    const [a, b] = [await service.challenge(ctx()), await service.challenge(ctx())];
    const drawn = [a, b].map((c) => c.options.challenge as string);
    assert.notStrictEqual(a.challengeId, b.challengeId);
    assert.notStrictEqual(drawn[0], drawn[1]);
    assert.strictEqual(Buffer.from(a.challengeId, 'base64url').length, 16);
    assert.strictEqual(Buffer.from(drawn[0], 'base64url').length, 32);
  });

  it('shows the authenticator the email of the identity, its name without one, and else its id', async () => {
    const shown = async () => ((await service.registrationOptions(ALICE, ctx())).options as { user: { name: string } }).user.name;
    assert.strictEqual(await shown(), ALICE.id);
    for (const [display, expected] of [
      [{ email: 'alice@example.test', name: 'Alice' }, 'alice@example.test'],
      [{ email: '', name: 'Alice' }, 'Alice'],
    ] as const) {
      await restart({}, (container) => container.register(() => ({ display: async () => display })).as(IdentityStore));
      assert.strictEqual(await shown(), expected);
    }
  });

  it('registration options ask for a discoverable credential of the identity on the configured relying party', async () => {
    const { challengeId, options } = await service.registrationOptions(ALICE, ctx());
    const o = options as { rp: { id: string }; user: { id: string }; authenticatorSelection: { residentKey: string; userVerification: string }; challenge: string };
    assert.ok(challengeId.length > 0);
    assert.strictEqual(o.rp.id, RP_ID);
    assert.strictEqual(Buffer.from(o.user.id, 'base64url').toString('utf8'), ALICE.id);
    assert.strictEqual(o.authenticatorSelection.residentKey, 'required');
    assert.strictEqual(o.authenticatorSelection.userVerification, 'preferred');
  });

  it('register stores the passkey and lists it, never the public key', async () => {
    const r = await register(ORIGIN, 'Laptop');
    assert.ok(r.ok, JSON.stringify(r));
    assert.strictEqual(r.passkey.id, key.credentialId);
    assert.strictEqual(r.passkey.name, 'Laptop');
    const listed = await service.list(ALICE);
    assert.deepStrictEqual(
      listed.map((p) => p.id),
      [key.credentialId],
    );
    assert.ok(!('publicKey' in listed[0]));
    assert.deepStrictEqual(await service.list(BOB), []);
    assert.ok(events.all().some((e) => e.type === 'passkey.register' && e.outcome === 'success' && e.identity?.id === ALICE.id));
  });

  it('a registered passkey logs in through PasskeyStrategy', async () => {
    assert.ok((await register()).ok);
    const strategy = await app.resolve(AuthenticationStrategy);
    const { challengeId, options } = await service.challenge(ctx({ purpose: 'login' }));
    const out = await strategy.verify({ kind: 'webauthn', challengeId, response: key.get(options as { challenge: string }, ORIGIN) }, ctx({ purpose: 'login' }));
    assert.ok(out.ok, JSON.stringify(out));
    assert.deepStrictEqual(out.ok && out.identity, ALICE);
  });

  it('a login challenge allows any discoverable credential', async () => {
    const { options } = await service.challenge(ctx({ purpose: 'login' }));
    const o = options as { rpId: string; allowCredentials?: unknown[]; userVerification: string };
    assert.strictEqual(o.rpId, RP_ID);
    assert.deepStrictEqual(o.allowCredentials ?? [], []);
  });

  it('an MFA challenge allows only the identity’s credentials', async () => {
    assert.ok((await register()).ok);
    const { options } = await service.challenge(ctx(), ALICE);
    assert.deepStrictEqual(
      (options as { allowCredentials: { id: string }[] }).allowCredentials.map((c) => c.id),
      [key.credentialId],
    );
  });

  it('register refuses a used challenge, another identity’s challenge and a foreign origin', async () => {
    const { challengeId, options } = await service.registrationOptions(ALICE, ctx());
    const response = key.create(options as CreationOptions, ORIGIN);
    assert.deepStrictEqual(await service.register(BOB, { challengeId, response }, ctx()), { ok: false, code: 'invalid_response' });
    assert.deepStrictEqual(await service.register(ALICE, { challengeId, response }, ctx()), { ok: false, code: 'invalid_response' }, 'the refused attempt used the challenge up');
    assert.deepStrictEqual(await register(EVIL_ORIGIN), { ok: false, code: 'invalid_response' });
    assert.deepStrictEqual(await service.list(ALICE), []);
    assert.ok(events.all().some((e) => e.type === 'passkey.register' && e.outcome === 'failure'));
  });

  it('register refuses an expired challenge', async () => {
    const { challengeId, options } = await service.registrationOptions(ALICE, ctx());
    const response = key.create(options as CreationOptions, ORIGIN);
    clock.advance(301_000);
    assert.deepStrictEqual(await service.register(ALICE, { challengeId, response }, ctx()), { ok: false, code: 'invalid_response' });
  });

  it('register refuses a credential that is registered already', async () => {
    assert.ok((await register()).ok);
    assert.deepStrictEqual(await register(), { ok: false, code: 'duplicate' });
    assert.strictEqual((await service.list(ALICE)).length, 1);
  });

  it('register refuses malformed input', async () => {
    const { challengeId } = await service.registrationOptions(ALICE, ctx());
    for (const response of [null, 'x', {}, { id: 'a', response: {} }]) {
      assert.deepStrictEqual(await service.register(ALICE, { challengeId, response }, ctx()), { ok: false, code: 'invalid_response' }, JSON.stringify(response));
    }
  });

  it('remove deletes only the identity’s own passkey', async () => {
    assert.ok((await register()).ok);
    assert.strictEqual(await service.remove(BOB, key.credentialId, ctx()), false);
    assert.strictEqual((await service.list(ALICE)).length, 1);
    assert.strictEqual(await service.remove(ALICE, key.credentialId, ctx()), true);
    assert.deepStrictEqual(await service.list(ALICE), []);
    assert.strictEqual(await service.remove(ALICE, key.credentialId, ctx()), false);
    assert.ok(events.all().some((e) => e.type === 'passkey.remove' && e.outcome === 'success'));
  });

  it('no event carries the public key, the attestation or the challenge', async () => {
    const { challengeId, options } = await service.registrationOptions(ALICE, ctx());
    const response = key.create(options as CreationOptions, ORIGIN);
    await service.register(ALICE, { challengeId, response }, ctx());
    const seen = JSON.stringify(events.all());
    for (const secret of [(options as { challenge: string }).challenge, challengeId, response.response.attestationObject, Buffer.from(key.cosePublicKey()).toString('base64url')]) {
      assert.ok(!seen.includes(secret));
    }
  });
});
