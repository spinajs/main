# Sign a test user in without a database

Code that checks who the caller is needs a `Principal`, and a realistic one comes from a login: method, assurance level, MFA steps, session handle. `FakeAuthnService` runs that login over in-memory fakes, so a unit test gets the same `Principal` shape the app gets, with no database, no HTTP server and no booted app.

## When to use

- A service, a guard or a policy takes a `Principal` and decides on `principal.id`, `principal.authn.assurance` or `principal.attributes`.
- A rule depends on how the user signed in: a second factor passed, a token instead of a session.
- You want to assert the audit events a login publishes.

## What you need

- Packages: `@spinajs/authn-testing` and `mocha` (dev dependencies), `@spinajs/authn` for the types.
- Nothing else: the kit registers nothing in DI and reads no config. See [Fakes](../01-fakes.md).

## Steps

1. Build one set of fakes per test: the identity and password stores, a `FakeMfaStep`, the throttle, the session issuer, an event recorder and a principal factory. Hand them to `FakeAuthnService`.
2. Seed users with `fakeSeedPort(identities, passwords)`. It stores `fakeHash(password)`, the hash `FakeStrategy.password` checks. The kit users `ALICE` and `BOB` carry a login and a password.
3. Enrol a user in the MFA step with `totp.enrol(id)` when the test needs a second factor. `EnrolledMfaPolicy` then answers `mfa_required`, and `totp.nextCode(id)` gives a code that `completeMfa` accepts once.
4. Assert the result with `expectSuccess` (it narrows the type), then call `principalOf(result)` and hand the `Principal` to the code under test.

```ts sample
import 'mocha';
import assert from 'node:assert/strict';
import type { IdentityRef, Principal } from '@spinajs/authn';
import {
  ALICE,
  BOB,
  EnrolledMfaPolicy,
  FakeAuthnService,
  FakeBackoffThrottle,
  FakeClock,
  FakeIdentityStore,
  FakeMfaStep,
  FakeStrategy,
  MemoryLinkStore,
  MemoryPasswordCredentialStore,
  MemorySessionIssuer,
  RecordingEventListener,
  RecordingPrincipalFactory,
  expectSuccess,
  fakeSeedPort,
  pw,
  throttleParams,
} from '@spinajs/authn-testing';
import type { KitUser } from '@spinajs/authn-testing';

interface Order {
  readonly ownerId: string;
  readonly total: number;
}

// The code under test: refunds above 500 need a second factor.
function mayRefund(principal: Principal, order: Order): boolean {
  if (!principal.authenticated || principal.id !== order.ownerId) return false;
  return order.total <= 500 || principal.authn?.assurance === 'aal2';
}

function testAuthn() {
  const clock = new FakeClock();
  const identities = new FakeIdentityStore();
  const passwords = new MemoryPasswordCredentialStore();
  const totp = new FakeMfaStep({ name: 'totp' });
  const events = new RecordingEventListener();
  const service = new FakeAuthnService({
    strategies: [FakeStrategy.password({ identities, passwords })],
    throttle: new FakeBackoffThrottle(throttleParams()),
    identities,
    links: new MemoryLinkStore(),
    linking: { jit: false, byVerifiedEmail: false },
    policy: new EnrolledMfaPolicy([totp]),
    steps: [totp],
    sessions: new MemorySessionIssuer(),
    listeners: [events],
    principals: new RecordingPrincipalFactory(),
  });

  return {
    totp,
    events,
    seed: (user: KitUser) => fakeSeedPort(identities, passwords).user({ login: user.login, password: user.password }),

    async signIn(id: IdentityRef, user: KitUser): Promise<Principal> {
      const first = await service.authenticate(pw(user.login, user.password), clock.ctx());
      const result = first.status === 'mfa_required' ? await service.completeMfa(first.pending, 'totp', totp.nextCode(id), clock.ctx({ session: first.pending })) : first;
      expectSuccess(result);
      return service.principalOf(result);
    },
  };
}

describe('mayRefund', () => {
  let authn: ReturnType<typeof testAuthn>;

  beforeEach(() => {
    authn = testAuthn();
  });

  it('lets the owner refund a small order after a password login', async () => {
    const alice = await authn.seed(ALICE);
    const principal = await authn.signIn(alice, ALICE);

    assert.equal(principal.authn?.assurance, 'aal1');
    assert.equal(mayRefund(principal, { ownerId: alice.id, total: 120 }), true);
    assert.equal(mayRefund(principal, { ownerId: alice.id, total: 900 }), false);
  });

  it('allows a large refund once the second factor passed', async () => {
    const alice = await authn.seed(ALICE);
    authn.totp.enrol(alice);
    const principal = await authn.signIn(alice, ALICE);

    assert.equal(principal.authn?.assurance, 'aal2');
    assert.deepEqual(principal.authn?.mfa, ['totp']);
    assert.equal(mayRefund(principal, { ownerId: alice.id, total: 900 }), true);
    assert.equal(authn.events.ofType('mfa.verify').length, 1);
  });

  it('refuses another user', async () => {
    const alice = await authn.seed(ALICE);
    const bob = await authn.seed(BOB);
    const principal = await authn.signIn(bob, BOB);

    assert.equal(mayRefund(principal, { ownerId: alice.id, total: 120 }), false);
  });
});
```

## How it works

- `authenticate` follows the core flow: it counts the attempt in the throttle, calls `strategy.verify`, checks the identity status, asks the `MfaPolicy`, then issues a session. A user enrolled in `totp` gets a pending session and `mfa_required` instead.
- `completeMfa` verifies the code with the step and elevates the session to `aal2` with `mfa: ['totp']`.
- `principalOf` passes the session's facts to `RecordingPrincipalFactory`, so `principal.authn` holds the method, the strategy, the assurance, the steps and the session handle.
- Every fake keeps its state in the instance, so a new `testAuthn()` per test shares nothing with the previous one.

See [Fake authentication service](../02-fake-authn-service.md) for every step and the events each one publishes.

## Variations

- **Attributes on every principal.** `new RecordingPrincipalFactory({ derive: (id) => ({ tenant: 'acme' }) })` adds the attributes to each `principal.attributes`, for code that reads roles or a tenant from there.
- **A token caller instead of a session.** Add `FakeStrategy.bearer({ tokens: new Map([['tok-1', alice]]) })` to `strategies` and call `authenticate({ kind: 'bearer', token: 'tok-1' }, clock.ctx({ purpose: 'request' }))`. The success has no session, and the principal's `source` is `'token'`.
- **Recovery codes.** `FakeMfaStep` issues ten recovery codes by default. Pass the step name `'recovery'` to `completeMfa` with a code from `confirmEnrolment` or `regenerateRecoveryCodes`.
- **Only a `Principal`, no login.** When the code under test never cares how the user signed in, build the object directly with `userPrincipal` of `@spinajs/authz-testing`. See [Principal builders](../../authz-testing/02-principals.md).
- **Code that resolves `AuthnService` from DI.** `FakeAuthnService` extends the `AuthnService` contract, so a test app can register it: `register: (c) => c.register(() => service).as(AuthnService)` in `useTestApp`. See [Boot a fresh app for each test](../../testing/recipes/01-fresh-app-per-test.md).

## Pitfalls

- **Calling `authenticate` without asserting the result.** A wrong password answers `{ status: 'failure' }`; it never throws. Always pass the result through `expectSuccess` or `expectMfaRequired`.
- **Seeding a hash the strategy does not check.** `fakeSeedPort` stores `fakeHash(password)`, which only `FakeStrategy.password` accepts. A real argon2 strategy refuses it.
- **Sharing fakes between tests.** A throttle or step from an earlier test keeps its counters and codes. Build the set in `beforeEach`.
- **Moving time for sessions.** `MemorySessionIssuer` reads `Date.now()`. `clock.advance()` reaches it only after `clock.install()`; uninstall in a `finally` or an `after` hook.

## See also

- [Fakes](../01-fakes.md)
- [Fake authentication service](../02-fake-authn-service.md)
- [Test helpers](../07-test-helpers.md)
- [Test the failure paths of your login code](02-test-login-failure-paths.md)
- [Sign a user in from code](../../authn/recipes/01-sign-in-from-code.md)
