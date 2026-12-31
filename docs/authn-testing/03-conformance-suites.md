# Conformance suites

Mocha suites that check your own implementation of an authn contract: an `AuthenticationStrategy`, an `IdentityStore` with its `PasswordCredentialStore`, a `SessionIssuer`, a `SecretStore`, an `IdentityLinkStore`, an `AuthnThrottle` or a `ProviderTokenStore`. Run them in the test suite of the package that ships the implementation.

| Suite | Checks | Your factory returns |
| --- | --- | --- |
| `runStrategyConformance` | One `AuthenticationStrategy` | `StrategySubject` |
| `runIdentityStoreConformance` | `IdentityStore` and `PasswordCredentialStore` | `IdentitySubject` |
| `runSessionIssuerConformance` | `SessionIssuer`: rules A07, A08, A09, A34 (store facets) | `Harness` with `sessions`, `sessionStorage`, `seed` |
| `runSecretStoreConformance` | `SecretStore`: rule A11 (store facet) | `Harness` with `secrets`, `secretStorage`, `seed` |
| `runLinkStoreConformance` | `IdentityLinkStore`: rule A19 (store facet) | `Harness` with `links`, `seed` |
| `runThrottleConformance` | `AuthnThrottle`: rules A05, A06 (store facets) | `Harness` with `throttle` |
| `runNonceStoreConformance` | `NonceStore` | The store |
| `runKeyStoreConformance` | The `KeyStore` of `@spinajs/authn-keys` | `KeyStorePort` |
| `runMfaStoreConformance` | The `MfaSecretStore` of `@spinajs/authn-totp` | `MfaStorePort` |
| `runTokenServiceConformance` | `TokenService` | `TokenServiceUnderTest` |
| `runProviderTokenStoreConformance` | `ProviderTokenStore` | The store |

The last five rows are the [direct store runners](#direct-store-and-service-runners), which take a plain factory and need no harness.

## How it works

1. Call the suite at the top level of a spec file, or inside a `describe`. It registers mocha tests through the `describe`, `it` and `after` globals.
2. For each case the suite starts a fresh `FakeClock`, installed on `Date` unless you pass `fakeDate: false`.
3. It calls your factory with `{ clock }` (strategy, identity) or a `HarnessContext` (store wrappers), and runs the case against what it returns.
4. It calls `dispose()` on the subject or harness once, on every exit path, bounded to 5 s, then uninstalls the clock. A dispose error fails the case; it never hides the case's own error.
5. A case that does not apply to your subject is marked pending in its title and in a summary printed after the suite. It never passes silently.

The store wrappers run the [behaviour rules](05-behaviour-rules.md) of their facets with every facet claimed: a port your harness lacks, or config it throws `UnsupportedConfig` for, **fails** the case instead of leaving it pending.

## Strategy conformance

`runStrategyConformance(factory, options?)` registers nine cases, each titled `conformance: <case>`:

| Case | Passes when |
| --- | --- |
| name, kinds and interactive are declared | `name` and every kind are non-empty strings, `kinds` is non-empty, `interactive` is a boolean |
| verify accepts valid credentials | `valid()` gives `ok: true` with exactly one of `identity` and `external`, and a non-empty `method` |
| verify answers invalid and unknown credentials alike without throwing | `invalid()` gives exactly `{ ok: false, reason }` with a known reason, and `unknown()` gives the same outcome |
| an undeclared kind is unsupported_credentials | Kind `authn-testing-undeclared` gives `{ ok: false, reason: 'unsupported_credentials' }` |
| verify has no session or event side effects | Session count and event list are unchanged after verifying valid, invalid and unknown credentials |
| throttle keys are stable | Two `throttleKeys()` calls with the same credentials agree |
| throttle key values carry no secret | No key value contains a string from `secretsOf()` that is 8 characters or longer |
| a non-interactive strategy returns account and account-ip keys from a stable id | Both key kinds are present, and `sameId()` gives the same keys; pending for interactive strategies |
| A02 verify takes the same time for unknown accounts | The median times of `invalid()` and `unknown()` agree (see [timing](07-test-helpers.md#timing-comparison)); pending without `unknown()` or with `timing: false` |

Each case passes the strategy a context from `clock.ctx()` with `purpose` `'login'` for an interactive strategy and `'request'` otherwise.

### `StrategySubject`

| Member | Required | Meaning |
| --- | --- | --- |
| `strategy` | yes | The strategy under test |
| `valid()` | yes | Fresh credentials it accepts; a new `jti` or nonce on each call where the strategy needs one |
| `invalid()` | yes | A known account with a wrong secret |
| `unknown()` | no | An account that does not exist; leave it out for strategies without an account lookup (OIDC, JWT) |
| `sameId()` | no | Other credentials with the same stable id as `valid()`; non-interactive strategies |
| `secretsOf(c)` | yes | The secret parts of `c` (password, token, JWS, signature) that must never appear in a key |
| `sessions` | yes | `{ count(): Promise<number> }` over the sessions in the strategy's container |
| `events` | yes | An `EventsPort` (`all()`, `clear()`), for example a `RecordingEventListener` |
| `dispose()` | no | Releases what the factory made |

### Options

| Key | Type | Default | Allowed values | Meaning |
| --- | --- | --- | --- | --- |
| `title` | `string` | `'strategy conformance'` | any | Title of the outer `describe`; pass one, since the default names no strategy |
| `timing` | `TimingOptions \| false` | timing defaults | `false` or `{ runs, warmup, tolerance, noiseFloorMs, retries }` | Options of the timing case; `false` makes it pending |
| `fakeDate` | `boolean` | `true` | `true`, `false` | Install the case clock on `Date` |
| `timeoutMs` | `number` | `600000` | milliseconds | Timeout of the timing case only; other cases use 10 s |

## Identity store conformance

`runIdentityStoreConformance(factory, { title? })` registers 13 cases titled `identity store: <case>`. The clock is always installed.

| Area | Cases |
| --- | --- |
| Lookup | Finds by login and by email; an unknown login is `null`; `display` gives the email |
| Status | `status` reflects `active: false`, `banned`, `deleted` and `invitePending`, each with `exists: true` |
| Password reads and writes | No password reads `null`; a set hash reads back verbatim; an unconditional `set` answers `true` and overwrites |
| Compare-and-set | A conditional `set` writes only over the expected value; with `null` only where no password is stored; of 8 parallel conditional sets over one value exactly one writes |
| JIT | `provision` exists exactly when `jit` is `true` |

`IdentitySubject` holds `store`, `passwords`, `seed` (a `SeedPort` that writes into your stores), `jit` and an optional `dispose()`.

## Store conformance wrappers

`runSessionIssuerConformance`, `runSecretStoreConformance`, `runLinkStoreConformance` and `runThrottleConformance` take a `HarnessFactory` and `StoreConformanceOptions`: the [`RunOptions`](04-behaviour-runner.md#configuration) of the behaviour runner without `facets` and `claim`.

Apply `ctx.config` in your factory. The store cases set these keys:

| Wrapper | Ports | Config the cases set |
| --- | --- | --- |
| `runSessionIssuerConformance` | `sessions`, `sessionStorage`, `seed` | `authn.session.expiration.ttl` and `maxLifetime` (minutes), `authn.session.pendingTtlSeconds` |
| `runSecretStoreConformance` | `secrets`, `secretStorage`, `seed` | none in the store facet |
| `runLinkStoreConformance` | `links`, `seed` | none in the store facet |
| `runThrottleConformance` | `throttle` (`{ throttle, params }`) | `authn.throttle.*`; build the throttle from `throttleParams(ctx.config)` and report the same `params` |

`sessionStorage` needs `storedKeys()` (every storage key the store holds). `secretStorage.rows()` lists the stored rows with `identity`, `purpose`, `hash`, `expiresAt` and `usedAt`. For `seed`, `fakeSeedPort(new FakeIdentityStore(), new MemoryPasswordCredentialStore())` is enough when the store under test keeps no identities.

## Direct store and service runners

`runNonceStoreConformance`, `runKeyStoreConformance`, `runMfaStoreConformance`, `runTokenServiceConformance` and `runProviderTokenStoreConformance` share one signature:

```ts
runNonceStoreConformance(name: string, make: () => Promise<NonceStore>, opts?: ConformanceOptions): void
```

`name` titles the outer `describe`. `make` runs once per case and must return a store that holds no data, so clear shared tables at its start. If the subject has a `dispose()` it runs after the case. `ConformanceOptions` is `{ timeoutMs?: number; bdd?: BddApi }`; `timeoutMs` bounds one case (10 s by default).

`KeyStorePort` and `MfaStorePort` describe the shape of `KeyStore` and `MfaSecretStore` structurally, because the kit does not depend on `@spinajs/authn-keys` or `@spinajs/authn-totp`. The stores of those packages are assignable to them as they are.

| Runner | Cases |
| --- | --- |
| `runNonceStoreConformance` | The first `claim` is `true` and the second `false`; keys are independent; of 10 parallel claims one wins; an expired key can be claimed again, once; of 10 parallel claims over an expired key one takes it over; an `expiresAt` at or before `now` is never live; 160 characters are accepted and 161 throw `InvalidArgument` |
| `runKeyStoreConformance` | `insert` then `get` round-trips every field; an unknown `kid` is `null`; a taken `kid` or thumbprint is `duplicate`; of 10 parallel inserts one wins; `revoke` keeps the key readable with `revokedAt` and listed; a second `revoke` is `already` and keeps the first time; `revoke` by another owner, another owner type or of an unknown `kid` is `none`; of 10 parallel revokes one wins; `touch` sets `lastUsedAt` only; `listByOwner` never returns another owner's key |
| `runMfaStoreConformance` | `put` stores the cipher text verbatim and unconfirmed; `put` replaces an unconfirmed step but never a confirmed one; `confirm` is `true` once and honours `expectedSecretEnc`; `acceptStep` is `true` once per time step, `false` for the same or a lower one, `true` for the next, and one of 10 parallel calls wins; steps and identities are independent; a recovery code is single use, bound to its identity, and one of 10 parallel redeems wins; `replaceRecoveryCodes` voids the old set and refuses repeated or empty codes; `removeRecoveryCodes` leaves none |
| `runTokenServiceConformance` | `create` returns the plaintext once and `list` never holds it; `validate` accepts the plaintext, fails with `invalid_credentials` for an unknown token, `revoked` after `revoke` and `expired` after expiry; `revoke` by another owner is `false` (no IDOR); `revokeAllFor` returns the count of live tokens and invalidates them, agent tokens included; `create` refuses a missing expiry or one not after now with `invalid_expiry`; `rotate` returns a new plaintext for the same token, ends the old one at once or after `graceSeconds` (and at the token's own expiry or revoke), keeps only one old secret in grace, is owner-bound (`not_found`) and refuses a bad grace; `update` narrows roles to a subset (`invalid_scope` for an added role, an empty list or an agent token), moves the expiry earlier only (`invalid_expiry`), renames, and is owner-bound; a cached validation sees a rotation or an update at once |
| `runProviderTokenStoreConformance` | `save` then `get` round-trips both tokens, the expiry, the scopes, the subject and the saved version, with `updatedAt` a `Date`; null tokens and an empty scope list round-trip; rows are keyed by identity and provider; `save` replaces the row, raises the version, moves `updatedAt` no earlier and clears a revocation; `saveIf` writes only while the version matches and returns the stored record with a higher version, is `null` on a removed row and creates nothing, and one of 10 parallel calls on one version wins; a version read before a `remove` matches no `saveIf`, `markRevoked` or `dropAccessToken` on the row a later `save` creates; `markRevoked` drops both tokens and keeps the reason; `markRevoked` and `dropAccessToken` on a replaced version change nothing (tokens and version) and are `false`, as are both on a missing row; `dropAccessToken` drops the access token and its expiry and keeps the rest; `remove` with a provider removes that row, without one every row of the identity, and returns the count; every method refuses a provider that is empty, over 64 characters or contains `\|` with `InvalidArgument`; `save` and `saveIf` refuse a subject that is empty or over 255 characters, an empty-string token and a scope that is empty or holds a space or a tab; `markRevoked` refuses a reason that is empty or over 64 characters; no refused call changes the row; a provider of 64 characters, a subject of 255 and a reason of 64 are accepted |

`runProviderTokenStoreConformance` reads the tokens back through `get`, so a store that encrypts them must decrypt on read. The cases compare a version only with one the store returned, or by order: a later write has a higher version, and a version never repeats for an identity and provider, also after `remove`. `MemoryProviderTokenStore` passes the suite; run it against your own store the same way:

```ts sample
import { MemoryProviderTokenStore, runProviderTokenStoreConformance } from '@spinajs/authn-testing';

runProviderTokenStoreConformance('MemoryProviderTokenStore', async () => new MemoryProviderTokenStore());
```

`runMfaStoreConformance` also checks that the storage holds no raw recovery code. Give the store a `dump(id)` that returns everything it holds for the identity as text (raw SQL for a database store); without it that case passes without checking.

`TokenServiceUnderTest` is `{ service, owners, dispose? }`. `owners.make()` returns a new identity the service accepts as a token owner (for a database service, one with its user row inserted). The cases pass `clock.ctx()` as the context and tick the clock to expire tokens, so the service must take its time from `ctx.now`.

### Example: check a store against memory and a database

```ts
runKeyStoreConformance('MemoryKeyStore conformance', async () => new MemoryKeyStore());

describe('OrmKeyStore conformance', function () {
  before(async () => {
    await bootSqlite();
  });

  runKeyStoreConformance('OrmKeyStore conformance (sqlite)', async () => {
    await clearKeys();
    return new OrmKeyStore();
  });
});
```

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| Strategy subject | none; your factory | none | none | Implement `StrategySubject` per strategy |
| Identity subject | none; your factory | none | none | Implement `IdentitySubject` over your stores |
| Store harness | none; your factory | none | none | Return the `Harness` ports listed above |
| Test API | the mocha globals | `describe`, `it`, `after` | none | Pass `bdd` to collect the cases without mocha; the kit's own tests do that |

## Important behaviour

- Every case gets a new subject. State from one case never reaches the next unless your factory shares it; clear shared tables at the start of the factory.
- The installed clock fakes `Date` only. A store that computes "now" in SQL (`now()`, `CURRENT_TIMESTAMP`) does not see it, and the expiry and backoff cases fail. Pass the Node time as a query parameter. See [time rules](04-behaviour-runner.md#time-rules).
- The timing case runs `warmup + runs` calls per side, up to `retries + 1` times. With a slow hash it can take minutes; raise `timeoutMs`, for example with `timingTimeoutMs(timingDefaults(), perCallMs)`.
- The A06 store facet makes thousands of throttle calls (one case makes 10,000 attempts). A database throttle needs a long `timeoutMs`; `@spinajs/authn-orm` passes 900 s.
- `verify` must not issue sessions or publish events: the service does that. The side-effect case fails a strategy that does.

## Best practices

- Pass `title` with the strategy or store name (and the driver name when you run one suite per database), so failures say which one broke.
- Mint every credential that has side effects (a token whose creation publishes `token.create`) in the factory, before the case body starts counting events.
- Make `invalid()` and `unknown()` cost the same lookup. When your strategy has no account apart from the secret (an API token), both may return a random secret of the right format.
- Build the throttle with `throttleParams(ctx.config)` rather than reading `ctx.config` yourself; it merges the overrides per flow and per key the way the cases expect.

## Patterns and antipatterns

```ts
// Don't: the factory ignores ctx.config, so the A06 cases that set their own backoff fail
runThrottleConformance(() => ({ throttle: { throttle: new MyThrottle(DEFAULT_THROTTLE), params: DEFAULT_THROTTLE } }));

// Do
runThrottleConformance((ctx) => {
  const params = throttleParams(ctx.config);
  return { throttle: { throttle: new MyThrottle(params), params } };
});
```

## Examples

### Check a kiosk PIN strategy

```ts sample
import 'mocha';
import { randomUUID } from 'node:crypto';
import { AuthenticationStrategy } from '@spinajs/authn/contracts';
import type { AuthnContext, Credentials, IdentityRef, StrategyOutcome, ThrottleKey } from '@spinajs/authn/contracts';
import { FakeIdentityStore, MemorySessionIssuer, RecordingEventListener, runStrategyConformance } from '@spinajs/authn-testing';
import type { StrategySubject } from '@spinajs/authn-testing';

class KioskPinStrategy extends AuthenticationStrategy {
  readonly name = 'kiosk-pin';
  readonly kinds = ['kiosk-pin'];
  readonly interactive = true;

  constructor(
    private readonly identities: FakeIdentityStore,
    private readonly pins: ReadonlyMap<string, string>,
  ) {
    super();
  }

  throttleKeys(c: Credentials, ctx: AuthnContext): readonly ThrottleKey[] {
    if (c.kind !== 'kiosk-pin') return [];
    const login = String((c as { login?: unknown }).login).toLowerCase();
    return [
      { kind: 'account', value: login },
      { kind: 'account-ip', value: `${login}|${ctx.ip ?? ''}` },
    ];
  }

  async verify(c: Credentials): Promise<StrategyOutcome> {
    if (c.kind !== 'kiosk-pin') return { ok: false, reason: 'unsupported_credentials' };
    const { login, pin } = c as { login?: unknown; pin?: unknown };
    const id: IdentityRef | null = await this.identities.findByLogin(String(login));
    const expected = id ? this.pins.get(id.id) : undefined;
    return id && expected === String(pin) ? { ok: true, identity: id, method: 'pin' } : { ok: false, reason: 'invalid_credentials' };
  }
}

async function kioskSubject(): Promise<StrategySubject> {
  const identities = new FakeIdentityStore();
  const clerk = identities.add({ login: 'clerk@example.test' });
  const strategy = new KioskPinStrategy(identities, new Map([[clerk.id, '48213906']]));
  const sessions = new MemorySessionIssuer();
  const pin = (login: string, value: string): Credentials => ({ kind: 'kiosk-pin', login, pin: value });

  return {
    strategy,
    valid: async () => pin('clerk@example.test', '48213906'),
    invalid: async () => pin('clerk@example.test', '00000000'),
    unknown: async () => pin(`${randomUUID()}@example.test`, '00000000'),
    secretsOf: (c) => [String((c as { pin?: unknown }).pin)],
    sessions: { count: async () => (await sessions.storage.storedKeys()).length },
    events: new RecordingEventListener(),
  };
}

runStrategyConformance(kioskSubject, { title: 'KioskPinStrategy conformance' });
```

### Check a session issuer

```ts sample
import 'mocha';
import { FakeIdentityStore, MemoryPasswordCredentialStore, MemorySessionIssuer, fakeSeedPort, runSessionIssuerConformance } from '@spinajs/authn-testing';

// Replace MemorySessionIssuer with your issuer; map the case config to its options.
runSessionIssuerConformance(
  (ctx) => {
    const s = ctx.config.authn?.session;
    const sessions = new MemorySessionIssuer({
      idleMinutes: s?.expiration?.ttl,
      absoluteMinutes: s?.expiration?.maxLifetime,
      pendingTtlSeconds: s?.pendingTtlSeconds,
    });
    return {
      sessions,
      sessionStorage: sessions.storage,
      seed: fakeSeedPort(new FakeIdentityStore(), new MemoryPasswordCredentialStore()),
    };
  },
  { title: 'session issuer conformance' },
);
```

### Check a database throttle per driver

`@spinajs/authn-orm` runs the throttle facets once per database:

```ts
for (const kind of DB_KINDS) {
  describe(`DbAuthnThrottle conformance (${kind})`, function () {
    // boot the database in before(), dispose it in after()
    runThrottleConformance(
      async (ctx) => {
        await rawQuery(db.driver, 'DELETE FROM authn_throttle', [], QueryContext.Delete);
        const params = throttleParams(ctx.config);
        return { throttle: { throttle: new DbAuthnThrottle(params), params } };
      },
      { title: `throttle conformance (${kind})`, timeoutMs: 900_000 },
    );
  });
}
```

## Related

- [Behaviour runner](04-behaviour-runner.md): the store wrappers are `runAuthnBehaviour` with fixed facets and claims.
- [Behaviour rules](05-behaviour-rules.md): what the A05 to A11 and A19 store facets check.
- [`@spinajs/authn-orm`](../authn-orm/README.md): SQL stores that pass these suites.
- [`@spinajs/authn`](../authn/README.md): the contracts the suites check.
