import assert from 'node:assert/strict';
import 'mocha';
import { ActionHook } from '@spinajs/hooks';
import type { ActionPattern, Hooks } from '@spinajs/hooks';
import { RecordingActionHook, refusingHook } from '@spinajs/hooks/testing';
import { EnrolledMfaPolicy, FakeAuthnService, FakeBackoffThrottle, FakeIdentityStore, FakeStrategy, MemoryLinkStore, MemoryPasswordCredentialStore, MemorySessionIssuer, RecordingEventListener, RecordingPrincipalFactory, fakeHash, kitHooks, throttleParams } from '../../src/index.js';

const ALICE = { login: 'alice@example.test', password: 'Alice-Pass-1234' };

class GroupSync extends ActionHook {
  readonly actions: readonly ActionPattern[] = ['authn.login.identified'];

  before(): void {
    throw new Error('the directory is down');
  }
}

function build(hooks: Hooks) {
  const identities = new FakeIdentityStore();
  const passwords = new MemoryPasswordCredentialStore();
  const events = new RecordingEventListener();
  const sessions = new MemorySessionIssuer();
  const service = new FakeAuthnService({
    strategies: [FakeStrategy.password({ identities, passwords })],
    throttle: new FakeBackoffThrottle(throttleParams({})),
    identities,
    links: new MemoryLinkStore(),
    linking: { jit: false, byVerifiedEmail: false },
    policy: new EnrolledMfaPolicy([]),
    steps: [],
    sessions,
    listeners: [events],
    principals: new RecordingPrincipalFactory(),
    hooks,
  });
  return { identities, passwords, events, sessions, service };
}

async function login(w: ReturnType<typeof build>) {
  const a = w.identities.add({ login: ALICE.login });
  await w.passwords.set(a, fakeHash(ALICE.password));
  const r = await w.service.authenticate({ kind: 'password', login: ALICE.login, password: ALICE.password }, { now: new Date(), purpose: 'login', ip: '192.0.2.10' });
  return { a, r };
}

describe('FakeAuthnService: authn.login.identified as the core maps it', () => {
  it('a refusal answers invalid_credentials and audits hook:<code>', async () => {
    const w = build(await kitHooks([refusingHook('authn.login.identified', 'kit-no')]));
    const { a, r } = await login(w);
    assert.deepStrictEqual(r, { status: 'failure', reason: 'invalid_credentials' });
    assert.deepStrictEqual(
      w.events.ofType('login').map((e) => [e.reason, e.identity, e.data]),
      [['hook:kit-no', a, undefined]],
    );
  });

  it('a failed hook audits hook_error with the hook class and why, as the core does', async () => {
    const w = build(await kitHooks([new GroupSync()]));
    const { r } = await login(w);
    assert.deepStrictEqual(r, { status: 'failure', reason: 'invalid_credentials' });
    assert.deepStrictEqual(
      w.events.ofType('login').map((e) => [e.reason, e.data]),
      [['hook_error', { hook: 'GroupSync', failure: 'error' }]],
    );
  });

  it('the hooks get a frozen copy of the identity', async () => {
    const recorder = new RecordingActionHook(['authn.login.identified']);
    const w = build(await kitHooks([recorder]));
    const { a, r } = await login(w);
    assert.strictEqual(r.status, 'success');
    const input = recorder.calls[0].input as { identity: object };
    assert.deepStrictEqual(input.identity, a);
    assert.notStrictEqual(input.identity, a);
    assert.ok(Object.isFrozen(input.identity));
  });
});
