# Test the failure paths of your login code

Your own login code (a route, a socket handshake, a CLI command) turns an `AuthenticationResult` into an answer. Its failure paths are the ones that leak information or lock users out: a banned account that answers differently, a throttled login without its `Retry-After`. The fakes produce each of these results on demand, and `FakeClock` walks the backoff without waiting.

## When to use

- You wrote code that calls `AuthnService.authenticate` and maps the result to a response.
- You must prove that a wrong password, an unknown login and a banned account get the same answer.
- You must prove that a throttled login carries its wait, and that the user gets in once the wait is over.

## What you need

- Packages: `@spinajs/authn-testing` and `mocha` (dev dependencies), `@spinajs/authn`.
- The setup of [Sign a test user in without a database](01-sign-in-a-test-user.md); this recipe swaps the throttle.

## Steps

1. Write the code under test against the `AuthnService` contract, so the test can pass a `FakeAuthnService`.
2. For a scripted refusal, use `RecordingThrottle`: `refuse(seconds)` refuses the next attempt with that delay.
3. For the real backoff schedule, use `FakeBackoffThrottle` with `throttleParams()`: five free login attempts per account, then a wait of 1 s that doubles per attempt. It reads `ctx.now`, so build each context with `clock.ctx()` after `clock.advance()`.
4. Flip an account's status with the seed port's `setStatus`, and read the real reason from the `login` failure events.

```ts sample
import 'mocha';
import assert from 'node:assert/strict';
import { AUTHN_FAILURE_BODY } from '@spinajs/authn';
import type { AuthnContext, AuthnService, AuthnThrottle } from '@spinajs/authn';
import {
  ALICE,
  EnrolledMfaPolicy,
  FakeAuthnService,
  FakeBackoffThrottle,
  FakeClock,
  FakeIdentityStore,
  FakeStrategy,
  MemoryLinkStore,
  MemoryPasswordCredentialStore,
  MemorySessionIssuer,
  NOBODY,
  RecordingEventListener,
  RecordingPrincipalFactory,
  RecordingThrottle,
  WRONG,
  fakeSeedPort,
  throttleParams,
} from '@spinajs/authn-testing';

interface LoginReply {
  readonly status: 200 | 202 | 401;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: unknown;
}

// The code under test.
async function loginReply(authn: AuthnService, login: string, password: string, ctx: AuthnContext): Promise<LoginReply> {
  const result = await authn.authenticate({ kind: 'password', login, password }, ctx);
  if (result.status === 'success') return { status: 200, headers: {}, body: { user: result.identity.id } };
  if (result.status === 'mfa_required') return { status: 202, headers: {}, body: { steps: result.steps } };
  const headers: Record<string, string> = result.reason === 'throttled' ? { 'Retry-After': String(result.retryAfterSeconds) } : {};
  return { status: 401, headers, body: AUTHN_FAILURE_BODY };
}

function testAuthn(throttle: AuthnThrottle) {
  const identities = new FakeIdentityStore();
  const passwords = new MemoryPasswordCredentialStore();
  const events = new RecordingEventListener();
  const service = new FakeAuthnService({
    strategies: [FakeStrategy.password({ identities, passwords })],
    throttle,
    identities,
    links: new MemoryLinkStore(),
    linking: { jit: false, byVerifiedEmail: false },
    policy: new EnrolledMfaPolicy([]),
    steps: [],
    sessions: new MemorySessionIssuer(),
    listeners: [events],
    principals: new RecordingPrincipalFactory(),
  });
  return { service, events, seed: fakeSeedPort(identities, passwords), clock: new FakeClock() };
}

describe('loginReply', () => {
  it('answers a wrong password, an unknown login and a banned account alike', async () => {
    const { service, events, seed, clock } = testAuthn(new FakeBackoffThrottle(throttleParams()));
    const alice = await seed.user({ login: ALICE.login, password: ALICE.password });

    const wrong = await loginReply(service, ALICE.login, WRONG, clock.ctx());
    const unknown = await loginReply(service, NOBODY, WRONG, clock.ctx());
    await seed.setStatus(alice, { banned: true });
    const banned = await loginReply(service, ALICE.login, ALICE.password, clock.ctx());

    assert.deepEqual(unknown, wrong);
    assert.deepEqual(banned, wrong);
    assert.equal(wrong.status, 401);
    // Only the audit trail tells them apart.
    assert.deepEqual(
      events.ofType('login').map((e) => e.reason),
      ['invalid_credentials', 'invalid_credentials', 'banned'],
    );
  });

  it('passes the wait of a throttled login on as Retry-After', async () => {
    const throttle = new RecordingThrottle();
    const { service, seed, clock } = testAuthn(throttle);
    await seed.user({ login: ALICE.login, password: ALICE.password });

    throttle.refuse(30);
    const reply = await loginReply(service, ALICE.login, ALICE.password, clock.ctx());

    assert.equal(reply.status, 401);
    assert.equal(reply.headers['Retry-After'], '30');
    assert.equal(throttle.succeeds.length, 0);
  });

  it('lets the user in once the backoff is over', async () => {
    const { service, events, seed, clock } = testAuthn(new FakeBackoffThrottle(throttleParams()));
    await seed.user({ login: ALICE.login, password: ALICE.password });

    for (let i = 0; i < throttleParams().login.account!.free; i++) {
      assert.equal((await loginReply(service, ALICE.login, WRONG, clock.ctx())).status, 401);
    }

    const early = await loginReply(service, ALICE.login, ALICE.password, clock.ctx());
    assert.equal(early.headers['Retry-After'], '1');
    assert.equal(events.ofType('throttle.block').length, 1);

    clock.advance(1000);
    assert.equal((await loginReply(service, ALICE.login, ALICE.password, clock.ctx())).status, 200);
  });
});
```

## How it works

- `FakeAuthnService` counts every login attempt in the throttle **before** the strategy checks the password, as the core does. A refused attempt never reaches `verify`, so the right password is refused too until the wait is over.
- `FakeBackoffThrottle` keeps one row per throttle key. After `free` attempts a key waits `min(baseDelayMs × 2^(n − free), maxDelayMs)`. A success resets the account key.
- A banned, deleted, inactive or unknown identity answers `invalid_credentials`; the `login` failure event carries the real reason. Your code cannot tell them apart, by design.
- `FakeClock` is not installed here: the throttle reads `ctx.now`, and `clock.ctx()` stamps the clock's time. Only the session, secret and link stores read `Date.now()`.

See [Fake authentication service](../02-fake-authn-service.md#how-it-works) for the order of the steps and [Fakes](../01-fakes.md#recordingthrottle-and-fakebackoffthrottle) for the backoff rules.

## Variations

- **Your own backoff settings.** `throttleParams({ authn: { throttle: { login: { account: { free: 3 } } } } })` merges the overrides over the defaults of `authn.throttle` per flow and key, the way the app's `authn.throttle` config does. Pass the result to `FakeBackoffThrottle`.
- **A wrong second factor.** Enrol the user in a `FakeMfaStep` and call `completeMfa(pending, step, '000000', ctx)`: a code that `nextCode` did not issue answers `invalid_credentials`, and the MFA flow has its own throttle (three free attempts).
- **An expired session.** `MemorySessionIssuer({ idleMinutes: 30 })` with an installed clock: `clock.advance(31 * 60_000)` and `restore(id)` answers `null`. See [the example in Fakes](../01-fakes.md#expire-an-idle-session).
- **A login rule that refuses.** Pass `hooks: await kitHooks([hook])` to `FakeAuthnService` to run `authn.login.identified`; a refusal answers `invalid_credentials` and the event reason `hook:<code>`. See [Add login rules with action hooks](../../authn/recipes/05-add-login-rules.md).

## Pitfalls

- **Reusing one context.** `clock.ctx()` copies the time when you call it. A context built before `clock.advance()` still carries the old time, and the throttle keeps refusing.
- **Sending `result.reason` to the client.** It tells an attacker which accounts exist. Assert that the replies are equal, as the first test does.
- **Mixing up the two throttles.** `RecordingThrottle` refuses only what you script and never backs off by itself; use it for "what does my code do with a refusal". Use `FakeBackoffThrottle` for "when does the user get in again".
- **Asserting a throttle on a per-request strategy the same way.** For a non-interactive strategy over a throttle with `peek` (`FakeBackoffThrottle`), the fake peeks before `verify` and counts only failures. See [Fake authentication service](../02-fake-authn-service.md#how-it-works).

## See also

- [Fake authentication service](../02-fake-authn-service.md)
- [Test helpers](../07-test-helpers.md)
- [Sign a test user in without a database](01-sign-in-a-test-user.md)
- [Sign a user in from code](../../authn/recipes/01-sign-in-from-code.md)
- [Slow down password guessing on several instances](../../authn/recipes/08-slow-down-password-guessing.md)
