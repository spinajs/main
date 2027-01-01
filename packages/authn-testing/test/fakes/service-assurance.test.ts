import assert from 'node:assert/strict';
import 'mocha';
import { EnrolledMfaPolicy, FakeAuthnService, FakeBackoffThrottle, FakeClock, FakeIdentityStore, FakeStrategy, MemoryLinkStore, MemorySessionIssuer, RecordingEventListener, RecordingPrincipalFactory, expectSuccess, throttleParams } from '../../src/index.js';

describe('FakeAuthnService: the second factor a strategy saw itself', () => {
  for (const interactive of [true, false]) {
    it(`${interactive ? 'a login keeps its assurance and mfaAt in the session' : 'a per-request credential keeps its assurance and drops mfaAt'}, as in the core`, async () => {
      const ctx = new FakeClock().ctx();
      const identities = new FakeIdentityStore();
      const identity = identities.add({ login: 'alice@example.test' });
      const sessions = new MemorySessionIssuer();
      const service = new FakeAuthnService({
        strategies: [new FakeStrategy({ name: 'passkey', kinds: ['webauthn'], interactive, keys: () => [], verify: () => ({ ok: true, identity, method: 'webauthn', assurance: 'aal2', mfaAt: ctx.now }) })],
        throttle: new FakeBackoffThrottle(throttleParams({})),
        identities,
        links: new MemoryLinkStore(),
        linking: { jit: false, byVerifiedEmail: false },
        policy: new EnrolledMfaPolicy([]),
        steps: [],
        sessions,
        listeners: [new RecordingEventListener()],
        principals: new RecordingPrincipalFactory(),
      });

      const done = await service.authenticate({ kind: 'webauthn' }, ctx);

      expectSuccess(done);
      const facts = done.session ? (await sessions.restore(done.session.id))!.facts : done.facts;
      assert.equal(facts.assurance, 'aal2');
      assert.deepEqual(facts.mfaAt, interactive ? ctx.now : undefined);
    });
  }
});
