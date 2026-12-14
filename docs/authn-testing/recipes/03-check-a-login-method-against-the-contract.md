# Check a login method of your own against the contract

A new `AuthenticationStrategy` has rules the type checker cannot see: answer an unknown account exactly like a wrong secret and in the same time, never put the secret into a throttle key, never issue a session or publish an event. `runStrategyConformance` registers mocha cases that check each rule against your strategy. The example checks the badge and PIN strategy from [Add a login method of your own](../../authn/recipes/02-add-a-login-method.md).

## When to use

- You wrote a strategy for a credential the shipped strategies do not take.
- You ship a strategy in a package and want its contract checked in CI.
- You changed how a strategy looks accounts up and must prove unknown accounts still cost the same.

## What you need

- Packages: `@spinajs/authn-testing` and `mocha` (dev dependencies), `@spinajs/authn`, `@spinajs/di`.
- A test double for what the strategy reads (here a `BadgeDirectory` in memory), with one known account.

## Steps

1. Build the strategy over test data. `@Autoinject` fills `Badges` only when DI resolves the class, so a small subclass sets it from the constructor.
2. Make the test double cost the same for an unknown badge: verify the PIN against `FAKE_DUMMY_HASH` when the badge does not exist.
3. Write a factory that returns a `StrategySubject`: the strategy, credentials it accepts (`valid`), a known badge with a wrong PIN (`invalid`), a badge nobody has (`unknown`), the secret parts of a credential (`secretsOf`) and two observers for side effects.
4. Call `runStrategyConformance(factory, { title })` at the top level of a spec file. Each case calls the factory again, so no state leaks between cases.

```ts sample
import 'mocha';
import { randomUUID } from 'node:crypto';
import { Autoinject, Injectable } from '@spinajs/di';
import { AuthenticationStrategy } from '@spinajs/authn';
import type { AuthnContext, Credentials, IdentityRef, StrategyOutcome, ThrottleKey } from '@spinajs/authn';
import { FAKE_DUMMY_HASH, MemorySessionIssuer, RecordingEventListener, fakeHash, fakeVerify, runStrategyConformance } from '@spinajs/authn-testing';
import type { StrategySubject } from '@spinajs/authn-testing';

// The strategy, as in the @spinajs/authn recipe.
abstract class BadgeDirectory {
  abstract check(badgeId: string, pin: string): Promise<IdentityRef | null>;
}

function badgeOf(c: Credentials): { badgeId: string; pin: string } | null {
  return c.kind === 'badge' && typeof c.badgeId === 'string' && typeof c.pin === 'string' ? { badgeId: c.badgeId, pin: c.pin } : null;
}

@Injectable(AuthenticationStrategy)
class BadgeStrategy extends AuthenticationStrategy {
  readonly name = 'badge';
  readonly kinds = ['badge'];
  readonly interactive = true;

  @Autoinject(BadgeDirectory)
  protected Badges: BadgeDirectory;

  throttleKeys(c: Credentials, _ctx: AuthnContext): readonly ThrottleKey[] {
    const badge = badgeOf(c);
    return badge ? [{ kind: 'account', value: `badge:${badge.badgeId}` }] : [];
  }

  async verify(c: Credentials, _ctx: AuthnContext): Promise<StrategyOutcome> {
    const badge = badgeOf(c);
    if (!badge) return { ok: false, reason: 'unsupported_credentials' };
    const holder = await this.Badges.check(badge.badgeId, badge.pin);
    return holder ? { ok: true, identity: holder, method: 'badge' } : { ok: false, reason: 'invalid_credentials' };
  }
}

// The test side.
class MemoryBadgeDirectory extends BadgeDirectory {
  private readonly badges = new Map<string, { holder: IdentityRef; pinHash: string }>();

  add(badgeId: string, holder: IdentityRef, pin: string): void {
    this.badges.set(badgeId, { holder, pinHash: fakeHash(pin) });
  }

  async check(badgeId: string, pin: string): Promise<IdentityRef | null> {
    const badge = this.badges.get(badgeId);
    const matches = fakeVerify(badge?.pinHash ?? FAKE_DUMMY_HASH, pin);
    return badge && matches ? badge.holder : null;
  }
}

class BadgeStrategyUnderTest extends BadgeStrategy {
  constructor(badges: BadgeDirectory) {
    super();
    this.Badges = badges;
  }
}

function badgeSubject(): StrategySubject {
  const badges = new MemoryBadgeDirectory();
  badges.add('B-1042', { type: 'user', id: randomUUID() }, '48213906');
  const sessions = new MemorySessionIssuer();
  const badge = (badgeId: string, pin: string): Credentials => ({ kind: 'badge', badgeId, pin });

  return {
    strategy: new BadgeStrategyUnderTest(badges),
    valid: async () => badge('B-1042', '48213906'),
    invalid: async () => badge('B-1042', '00000000'),
    unknown: async () => badge(`B-${randomUUID()}`, '00000000'),
    secretsOf: (c) => [badgeOf(c)?.pin ?? ''],
    sessions: { count: async () => (await sessions.storage.storedKeys()).length },
    events: new RecordingEventListener(),
  };
}

runStrategyConformance(badgeSubject, { title: 'BadgeStrategy conformance' });
```

The run prints nine cases titled `conformance: <case>`. One of them, the account and account-ip key check, applies to per-request strategies only: for this interactive one it shows as pending in its title and in the summary after the suite, never as a silent pass.

## How it works

For each case the suite starts a fresh `FakeClock` installed on `Date`, calls your factory, runs the case, calls `dispose()` when the subject has one, and uninstalls the clock.

| Case | What it catches |
| --- | --- |
| name, kinds and interactive are declared | An empty name or kind list |
| verify accepts valid credentials | A success without exactly one of `identity` and `external`, or without `method` |
| invalid and unknown credentials answer alike without throwing | A different reason or extra fields for an unknown account, which tells an attacker the account exists |
| an undeclared kind is `unsupported_credentials` | A strategy that answers `invalid_credentials` for a foreign shape and so hides the strategies listed after it |
| verify has no session or event side effects | A strategy that issues its own session or publishes events |
| throttle keys are stable, and carry no secret | Keys that change per call, or contain a secret of 8 characters or more |
| A02 verify takes the same time for unknown accounts | A fast path for unknown accounts: the medians of `invalid()` and `unknown()` must agree |

See [Conformance suites](../03-conformance-suites.md#strategy-conformance) for the exact checks and the timing options.

## Variations

- **A per-request strategy** (a token, a signed header). Add `sameId()`: other credentials with the same stable id as `valid()`. The key case then checks that both give the same `account` and `account-ip` keys.
- **No account lookup** (OIDC, JWT). Leave `unknown()` out; the timing case shows as pending.
- **A slow hash.** The timing case makes 220 calls per side per attempt, with two retries by default (four under CI). Raise its timeout with `timeoutMs: timingTimeoutMs(timingDefaults(), perCallMs)`, or tune `timing: { runs, warmup, tolerance, noiseFloorMs, retries }`.
- **Your own identity store.** `runIdentityStoreConformance` checks lookup by login and email, the status flags, password reads and the compare-and-set of `PasswordCredentialStore`, and that `provision` exists exactly when `jit` is set. The factory returns the store, the password store, a `SeedPort` that writes into them, and `jit`:

  ```ts
  runIdentityStoreConformance(
    async () => {
      await clearUserTables();
      return { store: new SqlIdentityStore(), passwords: new SqlPasswordStore(), seed: sqlSeedPort(), jit: false };
    },
    { title: 'SqlIdentityStore conformance' },
  );
  ```

- **Your own session issuer, secret store, link store or throttle.** `runSessionIssuerConformance`, `runSecretStoreConformance`, `runLinkStoreConformance` and `runThrottleConformance` run the behaviour rules of those stores against a harness you return. Build a throttle from `throttleParams(ctx.config)`, since the cases set their own backoff. See [Store conformance wrappers](../03-conformance-suites.md#store-conformance-wrappers).
- **A nonce, key, MFA or token store.** `runNonceStoreConformance(name, make)` and its siblings take a plain factory that returns an empty store. See [Direct store and service runners](../03-conformance-suites.md#direct-store-and-service-runners).
- **The whole stack.** `runAuthnBehaviour` runs the security rules A01 to A38 against your service, HTTP layer and boot. See [Behaviour runner](../04-behaviour-runner.md).

## Pitfalls

- **An unknown account that skips the hash.** Return early for a missing badge and the timing case fails, as it should. The case times the strategy over the directory you hand it: to check the real directory's lookup, run the suite over it too.
- **A short secret.** The key check ignores secrets under 8 characters. A 4-digit PIN in a throttle key passes it; derive keys from the account id only.
- **Minting credentials with side effects inside a case.** A token whose creation publishes an event, minted in `valid()`, fails the side-effect case. Mint it in the factory, before the case starts.
- **A database store that reads "now" from SQL.** The installed clock fakes `Date` only. Pass the Node time as a query parameter, or the expiry and backoff cases fail. See [Time rules](../04-behaviour-runner.md#time-rules).
- **The default title.** Without `title` the suite is called `strategy conformance`, which names no strategy. Pass one per strategy, and per driver when one suite runs per database.

## See also

- [Conformance suites](../03-conformance-suites.md)
- [Behaviour rules](../05-behaviour-rules.md)
- [Add a login method of your own](../../authn/recipes/02-add-a-login-method.md)
- [Strategies](../../authn/03-strategies.md)
- [Sign a test user in without a database](01-sign-in-a-test-user.md)
