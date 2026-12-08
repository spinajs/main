# `@spinajs/authn-cache`

Carries authentication credential changes between processes on the tag bus of [`@spinajs/cache`](../cache/README.md). A token or key revoked on one process, or an identity whose tokens were ended (a password reset, a deactivation, a deletion, a ban), is evicted from the credential caches of every process that tag bus reaches.

The credential caches do not move: each process keeps its own ([validation cache](../authn-token/01-token-service.md#validation-cache), [key cache](../authn-keys/02-key-registry.md#key-cache)). This package changes only how a change reaches the other processes. Sessions are not cached, so they need nothing from it.

## Install

```sh
npm install @spinajs/authn-cache
```

Import it once in the entry of every process, before the first token is validated:

```ts
import '@spinajs/authn-cache';
```

There is no configuration key: the import selects the bus. "Every process" includes workers and CLI commands that revoke (`authn:key-revoke`, a token delete): a process without the import uses the in-process bus, publishes nothing and logs nothing, and the other processes keep the credential until their cache TTL ends.

## How it works

Publishing, on the process that made the change:

1. `DbTokenService` (a revoke, a rotation, an update, `revokeAllFor`) or `DefaultKeyRegistry` (a key revoke) publishes a `CredentialChange` after its write.
2. `TagBusCredentialChangeBus.publish(change)` hands it to this process's listeners at once.
3. It writes the change as one tag: authn's own cache tag under `authn:`, that is `authn:token:<id>`, `authn:key:<kid>` or `authn:identity:<type>:<id>`.
4. It stamps the bump, remembers the stamp, bumps the tag in this process's cache stores and publishes the bump on `CacheService.bus`.

Receiving, on every process:

5. The tag bus delivers bumps. A bump this process published is recognised by its stamp and skipped: its listeners heard the change already.
6. Every `authn:` tag of a delivery becomes one change, once per delivery; other tags are ignored.
7. The token validation cache and the key cache evict as for a change made on this process.
8. The cache stores apply every bump, so a value cached with `@spinajs/cache` and tagged with `credentialBusTags(change)` is dropped too.

Which tag bus carries the changes is the choice of `@spinajs/cache` ([tag bus](../cache/01-bus-and-tiers.md#the-tag-bus)):

| Tag bus | A change reaches |
| --- | --- |
| `InProcessTagBus`, the default of `@spinajs/cache` alone | this process only: nothing is gained over the in-process credential bus |
| a bus another package ranks higher with `preferTagBus` | every process that bus reaches, within its delivery delay |
| the bus `cache.bus` names | what that bus reaches |

## Configuration

The package has no key of its own.

| Key | Owner | Meaning here |
| --- | --- | --- |
| `cache.bus` | `@spinajs/cache` | The tag bus that carries the changes. |
| `authn.token.cache.ttlSeconds`, `authn.keys.cache.ttlSeconds` | `@spinajs/authn-token`, `@spinajs/authn-keys` | How long a process that missed a change can still accept the credential (10 seconds by default). The tag bus shortens the usual case; these two values stay the bound. Do not raise them because this package is installed. |

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| Credential change bus | `CredentialChangeBus`, singleton, the last registration | `TagBusCredentialChangeBus` once this package is imported | `InProcessCredentialChangeBus` (`@spinajs/authn/bus`) | Subclass `TagBusCredentialChangeBus`: override the protected `retryMs` (listen retry delay), `transport()` (where the tag bus and the local apply come from) or `report()` (where failures go), and register it with `DI.register(MyBus).as(CredentialChangeBus)` after this package is imported. |

`credentialBusTags` and `readCredentialBusTag` are exported for code that tags cached values or reads the bus itself. `credentialBusTags({ kind: 'all' })` is `[]`: an `all` change drops only authn's credential caches, never a value you tagged.

```ts
import { cache } from '@spinajs/cache';
import { credentialBusTags } from '@spinajs/authn-cache';

await cache().wrap(`profile:${id}`, { ttl: '5m', tags: credentialBusTags({ kind: 'identity', identity: { type: 'user', id } }) }, load);
```

## Important behaviour

- **The publishing process hears a change once**, before the tag bus round trip.
- **A publish the tag bus refuses does not fail, and is not sent again.** The local listeners heard the change and the local cache stores applied it; the failure is counted (`cache.error`, `op: 'publish'`) and logged. Other processes evict when their cache TTL ends.
- **Every revocation waits for one tag bus publish** (and, the first time, for the cache to start). A failure never fails the revocation, which is stored before the publish starts.
- **Every process empties both credential caches once when it starts listening.** The credential caches are built at the first token validation or key read and can cache a check while this bus is still connecting to the cache, and a change made elsewhere in that moment is not heard here. So when the bus's first subscription to the tag bus is live it delivers `{ kind: 'all' }` to its own listeners: at most one more store read for each credential checked before the bus listened, usually none (the first validations in flight then are not stored either). Nothing else is dropped at start: a credential cache built later subscribes to a bus that already listens.
- **A process that cannot reach the cache when its credential caches are built** logs "Cannot listen on the cache tag bus, retrying" and retries every 5 seconds. Its first subscription comes when it can listen, and empties both caches as above: a change made elsewhere meanwhile costs one store read per credential in use, not the cache TTL.
- **A tag bus that may have lost deliveries** (`TagBus.onGap`: `RedisTagBus` after every subscription it makes, the first included) empties both credential caches of the process once more, as at start. At start on `RedisTagBus` that can be twice: once when the bus subscribes, once when Redis confirms. A connection that drops often costs one store read per credential in use after each reconnect; it never makes the process accept a revoked credential. The in-process tag bus never reports a gap.
- **`publish({ kind: 'all' })` stays in this process.** It empties this process's credential caches and puts nothing on the tag bus. No call makes every process forget every cached credential check at once (restart the processes, or wait for the cache TTL).
- **Revoke after your commit.** A change is delivered locally at once, also inside a transaction. authn's publishers write outside a transaction. When application code revokes inside its own transaction, a request of this process that validates the token before the commit caches it again, and nothing evicts it after the commit (the copy the tag bus delivers back is skipped as this process's own): this process may accept the token until its cache TTL ends.
- **The bus ends with its container**: `dispose()` runs on the container's `di.dispose` event and leaves the tag bus. A publish after that is delivered to no listener, counted and logged; the bus does not connect again.

## What a missed change costs

The process that makes a change stops accepting the credential at once. Every other process stops within the tag bus delay, or, when the change does not arrive, when its cached check is older than `authn.token.cache.ttlSeconds` or `authn.keys.cache.ttlSeconds`. A change does not arrive when:

- the tag bus refused the publish, or the cache could not start on the publishing process (counted and logged here);
- the tag bus lost it after it accepted it (a pub/sub message lost, a failed write that the tag bus handles itself);
- the publishing process stopped between its write and the publish, or did not import this package;
- the receiving process lost deliveries of a tag bus that does not report its gaps through `TagBus.onGap` (`RedisTagBus` reports every one).

Changes that revoke nothing are not carried: a user's own password change keeps API and agent tokens, and a status or role change made outside the `@spinajs/users` actions is seen when the cached check expires, in every process.

A process that was not running holds nothing to miss: a stopped process starts with empty caches, and a process that was suspended (a paused VM, a debugger) finds every cached check older than the cache TTL expired by the clock when it resumes.

Nothing of a credential leaves the process: the tag bus and a shared cache store see only `authn:token:<token id>`, `authn:key:<key id>` and `authn:identity:<type>:<id>`, never a secret or a hash. Whoever can publish on the tag bus can make processes forget cached checks (one store read each), never accept one.

## Related

- [Validation cache](../authn-token/01-token-service.md#validation-cache) and [key cache](../authn-keys/02-key-registry.md#key-cache): what a change evicts.
- [Contracts and packages](../authn/02-contracts-and-packages.md): the `CredentialChangeBus` port.
- [`@spinajs/cache`](../cache/README.md): tags, versions and the tag bus.
