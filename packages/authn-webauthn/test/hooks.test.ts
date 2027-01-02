import 'mocha';
import assert from 'node:assert/strict';
import { ActionHook, ActionRefused } from '@spinajs/hooks';
import { AuthnEventListener, PasskeyService } from '@spinajs/authn/contracts';
import type { AuthnContext, IdentityRef } from '@spinajs/authn/contracts';
import { FakeClock, RecordingEventListener, ScriptedActionHook } from '@spinajs/authn-testing';
import type { SoftAuthenticator } from '@spinajs/authn-testing';
import type { TestApp } from '@spinajs/testing';

import { WebAuthnCredentialStore } from '../src/contracts.js';
import '../src/service/index.js';
import { webauthnApp } from './support/app.js';
import { ALICE, ORIGIN, START, authenticator } from './support/fixtures.js';
import type { CreationOptions } from './support/fixtures.js';

const CODE = 'not-today';

describe('WebAuthnPasskeyService action hooks', function () {
  this.timeout(30000);
  let app: TestApp;
  let clock: FakeClock;
  let credentials: WebAuthnCredentialStore;
  let events: RecordingEventListener;
  let hook: ScriptedActionHook;
  let service: PasskeyService;
  let key: SoftAuthenticator;

  const ctx = (): AuthnContext => clock.ctx({ purpose: 'request' });

  async function register() {
    const { challengeId, options } = await service.registrationOptions(ALICE, ctx());
    return service.register(ALICE, { challengeId, response: key.create(options as CreationOptions, ORIGIN) }, ctx());
  }

  beforeEach(async () => {
    events = new RecordingEventListener();
    hook = new ScriptedActionHook();
    app = await webauthnApp({}, (container) => {
      container.register(() => events).as(AuthnEventListener);
      container.register(() => hook).as(ActionHook);
    });
    credentials = await app.resolve(WebAuthnCredentialStore);
    service = await app.resolve(PasskeyService);
    clock = new FakeClock(START);
    clock.install();
    key = authenticator('alice');
  });

  afterEach(async () => {
    clock.uninstall();
    await app.dispose();
  });

  it('a refused registration throws ActionRefused and leaves the credential store unchanged', async () => {
    hook.refuse('authn.passkey.register', CODE);
    await assert.rejects(register(), (err) => err instanceof ActionRefused && err.code === CODE);
    assert.deepStrictEqual(await credentials.listFor(ALICE), []);
    assert.ok(events.all().some((e) => e.type === 'passkey.register' && e.outcome === 'failure' && e.reason === `hook:${CODE}`));
  });

  it('the registration hook sees the verified credential id and runs before and after once', async () => {
    const r = await register();
    assert.ok(r.ok);
    const calls = hook.callsOf('authn.passkey.register');
    assert.deepStrictEqual(
      calls.map((c) => c.phase),
      ['before', 'after'],
    );
    assert.strictEqual((calls[0].input as { credentialId: string }).credentialId, key.credentialId);
  });

  it('an invalid registration reaches no hook', async () => {
    const { challengeId } = await service.registrationOptions(ALICE, ctx());
    assert.deepStrictEqual(await service.register(ALICE, { challengeId, response: {} }, ctx()), { ok: false, code: 'invalid_response' });
    assert.deepStrictEqual(hook.calls, []);
  });

  it('a hook writing the identity in place does not move the removal to another identity', async () => {
    assert.ok((await register()).ok);
    hook.tamper('authn.passkey.revoke', (input) => Object.assign(input.identity as IdentityRef, { id: 'someone-else' }));
    assert.strictEqual(await service.remove(ALICE, key.credentialId, ctx()), true);
    assert.deepStrictEqual(await credentials.listFor(ALICE), []);
    assert.deepStrictEqual(hook.landed(), []);
  });

  it('a refused removal throws ActionRefused and keeps the passkey', async () => {
    assert.ok((await register()).ok);
    hook.refuse('authn.passkey.revoke', CODE);
    await assert.rejects(service.remove(ALICE, key.credentialId, ctx()), ActionRefused);
    assert.deepStrictEqual(
      (await credentials.listFor(ALICE)).map((c) => c.credentialId),
      [key.credentialId],
    );
  });
});
