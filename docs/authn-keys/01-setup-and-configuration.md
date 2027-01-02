# Setup and configuration

Importing `@spinajs/authn-keys` registers the key registry, the stores, the JWS verifier and three strategies. You turn authentication by key on by listing the strategies in `authn.strategies` and setting an audience under `authn.keys`.

## How it works

1. Importing the package runs the `@Injectable` decorators. Each one registers a class in the root DI container, under its contract and under itself:
   - `DefaultKeyRegistry` as `KeyRegistry`,
   - `OrmKeyStore` as `KeyStore`,
   - `StrictJwsVerifier` as `JwsVerifier`,
   - `JwsAssertionStrategy`, `HttpSignatureStrategy` and `KeyChallengeStrategy` as `AuthenticationStrategy`.
2. The `@Model` and `@Migration` decorators register the `AuthnKey` model and the `AuthnKeys_2026_10_02_00_00_00` migration on the `default` connection.
3. The package's config file adds its `lib/cli` folder to `system.dirs.cli`, so the `spinajs` bin finds `authn:key-add`, `authn:key-list` and `authn:key-revoke`. It adds nothing else: the `authn.keys` defaults come from the configuration schema of this package, and the one of `assertion.typ` from the schema of `@spinajs/authn`.
4. At boot, the authn core's `StrategyRegistry` reads `authn.strategies` and picks each listed strategy by class name. A registered strategy that is not listed never runs. See [Strategies](../authn/03-strategies.md).
5. `JwsAssertionStrategy.resolve()` throws when `authn.keys.assertion.audience` is `null`. `KeyChallengeStrategy.resolve()` throws when both `authn.keys.challenge.audience` and `authn.keys.assertion.audience` are `null`. `HttpSignatureStrategy` needs no audience. Both also throw when no `NonceStore` is registered; see [Replay protection](07-replay-protection.md#booting-without-a-noncestore).
6. Every class reads its own part of `authn.keys` through `@Config`, and `KeyChallengeService` uses `assertion.audience` when `challenge.audience` is `null`. The schema checks the ranges: a value outside one fails the boot with `InvalidConfiguration` naming the key.

## Configuration

| Key | Type | Default | Allowed values | Meaning |
| --- | --- | --- | --- | --- |
| `authn.keys.algorithms` | `string[]` | `['EdDSA', 'ES256']` | non-empty, unique; `EdDSA`, `ES256` | Key types `register` accepts, and header `alg` values a JWS assertion may carry |
| `authn.keys.challenge.ttlSeconds` | `integer` | `120` | `1`-`3600` | Lifetime of a register or login challenge |
| `authn.keys.challenge.audience` | `string \| null` | `null` | non-empty string or `null` | The service name clients put in a challenge's signing input; `null` falls back to `assertion.audience` |
| `authn.keys.assertion.typ` | `string` | `'spinajs-client+jwt'` | non-empty string | The JWS header `typ` of a client assertion; `authn-http` also uses it to tell an assertion from a JWT |
| `authn.keys.assertion.audience` | `string \| null` | `null` | non-empty string or `null` | The `aud` claim an assertion must carry; required when `keys-jws` is listed |
| `authn.keys.assertion.maxLifetimeSeconds` | `integer` | `300` | `1`-`300` | Largest `exp - iat` of an assertion |
| `authn.keys.assertion.skewSeconds` | `integer` | `30` | `0`-`300` | Clock skew allowed on `iat` and `exp` |
| `authn.keys.httpSignature.maxAgeSeconds` | `integer` | `300` | `1`-`300` | Largest `expires - created` of a signature |
| `authn.keys.httpSignature.skewSeconds` | `integer` | `30` | `0`-`300` | How far `created` may lie in the future |
| `authn.keys.httpSignature.requiredComponents` | `string[]` | `['@method', '@target-uri', 'content-digest']` | component names | Components every signature must cover; `content-digest` only applies to a request with a body |
| `authn.keys.cache.ttlSeconds` | `integer` | `10` | `0`-`300` | Seconds `KeyRegistry.byId` serves a key from memory; `0` turns the cache off. See [Key cache](02-key-registry.md#key-cache) |
| `cache.caches.authn-keys.maxEntries` | `integer` | `10000` | `>= 0` | Cached keys held at most; the least recently used goes first. The other keys of a [named cache](../cache/README.md#configuration) work too, except `store`: with anything but `MemoryCacheStore` the application does not start, because keys stay in the memory of the process. |
| `authn.keys.signer` | `{ current, keys } \| null` | `null` | `keys` non-empty secret references to private JWKs; `current` one of their `kid`s | Registers a `JwsSigner`; see [Signing keys and rotation](10-signing-keys.md) |
| `authn.strategies` | `{ name, service }[]` | `[]` | see below | The strategies that run; owned by `@spinajs/authn` |

The strategy entries this package provides:

| `name` | `service` | Credential kind | Starts a session |
| --- | --- | --- | --- |
| `keys-jws` | `JwsAssertionStrategy` | `jws-assertion` | no |
| `keys-httpsig` | `HttpSignatureStrategy` | `http-signature` | no |
| `keys-challenge` | `KeyChallengeStrategy` | `key-challenge` | yes |

```ts
authn: {
  strategies: [
    { name: 'local', service: 'LocalPasswordStrategy' },
    { name: 'keys-jws', service: 'JwsAssertionStrategy' },
    { name: 'keys-httpsig', service: 'HttpSignatureStrategy' },
    { name: 'keys-challenge', service: 'KeyChallengeStrategy' },
  ],
  keys: {
    assertion: { audience: 'https://api.example.com' },
    // challenge.audience falls back to assertion.audience
  },
  http: {
    // authn-http builds the signed @target-uri from this origin; without it no request yields http-signature credentials
    publicOrigin: 'https://api.example.com',
  },
}
```

The package lists no strategy: list each one once, in one app config file. See [Config `authn.*`](../authn/13-configuration-and-boot-checks.md).

## Schema

The tables are on the `default` connection:

- `authn_key`: created by this package's migration `AuthnKeys_2026_10_02_00_00_00`. Columns in [Key store](03-key-store.md#schema).
- `authn_nonce`: created by `@spinajs/authn-orm`'s `AuthnInitial` migration, and its model is there too. Columns in [Replay protection](07-replay-protection.md#schema).

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| Key registry | `KeyRegistry` (`@spinajs/authn/contracts`), singleton | `DefaultKeyRegistry` | none | Subclass `DefaultKeyRegistry`, see [Key registry](02-key-registry.md#services-and-extension-points) |
| Key store | `KeyStore` (`@spinajs/authn/contracts`), singleton | `OrmKeyStore` | `MemoryKeyStore` of `@spinajs/authn-testing`, for tests | See [Key store](03-key-store.md#services-and-extension-points) |
| Nonce store | `NonceStore` (`@spinajs/authn/contracts`) | `DbNonceStore`, registered by `@spinajs/authn-orm`; this package registers none | `MemoryNonceStore` (`@spinajs/authn/nonces`, not registered) | See [Replay protection](07-replay-protection.md#services-and-extension-points) |
| JWS verifier | `JwsVerifier` (`@spinajs/authn/contracts`), singleton | `StrictJwsVerifier` | none | See [JWS and key material](08-jws-and-key-material.md#services-and-extension-points) |
| JWS signer | `JwsSigner`, singleton | `LocalJwsSigner`, only when `authn.keys.signer` is set | your own | See [Signing keys and rotation](10-signing-keys.md) |
| Strategies | `AuthenticationStrategy`, picked by class name from `authn.strategies` | `JwsAssertionStrategy`, `HttpSignatureStrategy`, `KeyChallengeStrategy` | your own | See [Custom key strategies](09-custom-key-strategies.md) |

The registry and the strategies also resolve services this package does not register:

| Needed by | Contract | Shipped by |
| --- | --- | --- |
| `KeyChallengeService` (used by `DefaultKeyRegistry` and `KeyChallengeStrategy`) | `SecretStore` | `DbSecretStore` in [`@spinajs/authn-orm`](../authn-orm/02-secret-store.md) |
| `DefaultKeyRegistry` (login challenge throttle) | `AuthnThrottle` | `MemoryAuthnThrottle` in `@spinajs/authn`, `DbAuthnThrottle` in [`@spinajs/authn-orm`](../authn-orm/01-throttle.md) |
| `DefaultKeyRegistry` (`key.register`, `key.revoke` events) | `AuthnAudit`, which delivers to every `AuthnEventListener` | `@spinajs/authn`, see [Audit and events](../authn/06-audit-events.md) |

`DefaultKeyRegistry` injects `AuthnThrottle` with a plain `@Autoinject`, so it takes the last registration of `AuthnThrottle`, not the one `authn.throttle.service` names.

## Important behaviour

- The schema fills the whole `authn.keys` block with defaults, even when the app sets none of it.
- Every module that reads `authn.keys` registers both schemas at import, so they apply even in a CLI process that never loads the `@spinajs/authn` root. There a violation does not fail the import; the first read throws `InvalidConfiguration` naming the path, for example `authn.keys.challenge.ttlSeconds`.
- A value set on the configuration at run time counts from the next use.
- The package config file lists the cache `authn-keys` under `cache.caches`. An application or a test that does not load the config files of the packages lists it itself: `cache: { caches: { 'authn-keys': {} } }`. Without it the `KeyRegistry` does not resolve, and the application or the command stops with `CacheConfigError`.
- In a child container that registers only its own registry or strategy, `KeyChallengeService` still comes from the root, with the configuration and the `SecretStore` of the root. Register it in the child too, or isolate the child, as `createTestApp({ scope: 'child' })` does.
- `authn.keys.algorithms` is read by `register` and by the JWS assertion check only. Dropping `ES256` stops new P-256 keys and P-256 assertions, but HTTP signatures and challenge logins of P-256 keys registered before still verify. Revoke those keys.
- A `requiredComponents` entry the signature base cannot hold (an unknown `@` name, `signature`, `signature-input`) makes every signed request fail. See [HTTP message signatures](06-http-signatures.md#how-it-works).
- `authn-http` turns its key routes off (404) while no `KeyRegistry` is registered or neither audience is set. Importing this package registers one.

## Best practices

- Set `authn.keys.assertion.audience` to the public URL clients call, and use the same value on the client side. Never derive it from a request.
- Set `challenge.audience` only when challenges must name a different service identity than assertions.
- Keep `assertion.maxLifetimeSeconds` low (60 is enough for a client that signs per request). A shorter lifetime shortens how long each `jti` is stored.
- List only the strategies you use. An unlisted strategy runs no code.

## Patterns and antipatterns

```ts
// Don't: keys-jws without an audience; JwsAssertionStrategy.resolve() throws at boot
authn: {
  strategies: [{ name: 'keys-jws', service: 'JwsAssertionStrategy' }],
}

// Do
authn: {
  strategies: [{ name: 'keys-jws', service: 'JwsAssertionStrategy' }],
  keys: { assertion: { audience: 'https://api.example.com' } },
}
```

## Examples

### Report the audiences in a health check

```ts sample
import { Autoinject, Injectable } from '@spinajs/di';
import { Config } from '@spinajs/configuration';
import { KeyChallengeService } from '@spinajs/authn-keys';

/** Reports which audience clients must sign for, as the strategies read it. */
@Injectable()
export class KeyAudiences {
  @Config('authn.keys.assertion.audience')
  protected Assertion: string | null;

  @Autoinject(KeyChallengeService)
  protected Challenges: KeyChallengeService;

  public report(): { assertion: string | null; challenge: string | null } {
    return { assertion: this.Assertion, challenge: this.Challenges.audience };
  }
}
```

## Related

- [`@spinajs/authn`](../authn/README.md): how a login runs, strategy dispatch, throttling.
- [`@spinajs/authn-http`](../authn-http/README.md): `authn.http.publicOrigin`, the extractors and the key routes.
- [`@spinajs/authn-orm`](../authn-orm/README.md): `SecretStore`, `AuthnThrottle` and `authn_nonce`.
- [Command discovery](../cli/05-command-discovery.md): how `system.dirs.cli` finds the key commands.
