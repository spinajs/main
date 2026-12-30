# `@spinajs/authn-cache`

Carries authentication credential changes between processes on the [message bus](../message-bus/README.md). A token or key revoked on one process, or an identity whose tokens were ended (a password reset, a deactivation, a deletion, a ban), is evicted from the credential caches of every process the message bus reaches.

The credential caches do not move: each process keeps its own ([validation cache](../authn-token/01-token-service.md#validation-cache), [key cache](../authn-keys/02-key-registry.md#key-cache)). This package changes only how a change reaches the other processes. Sessions are not cached, so they need nothing from it.

## Install

```sh
npm install @spinajs/authn-cache
```

Import it once in the entry of every process, before the first token is validated:

```ts
import '@spinajs/authn-cache';
```

Import a transport package too: [`@spinajs/cache-orm`](../cache-orm/03-tag-log.md#messages-of-the-message-bus) sends the messages through the database, [`@spinajs/cache-redis`](../cache-redis/02-message-transport.md) over Redis. Without one the changes stay in the process, as without this package.

There is no configuration key: the import selects the bus. "Every process" includes workers and CLI commands that revoke (`authn:key-revoke`, a token delete): a process without the import uses the in-process bus, publishes nothing and logs nothing, and the other processes keep the credential until their cache TTL ends.

## How it works

Publishing, on the process that made the change:

1. `DbTokenService` (a revoke, a rotation, an update, `revokeAllFor`, `revokeTenant`) or `DefaultKeyRegistry` (a key revoke) publishes a `CredentialChange` once its write is committed, also when the write is part of your transaction.
2. `MessageBusCredentialChangeBus.publish(change)` hands it to this process's listeners at once.
3. It writes the change as one tag: authn's own cache tag under `authn:`, that is `authn:token:<id>`, `authn:key:<kid>`, `authn:identity:<type>:<id>` or `authn:all`.
4. It publishes that tag on the message bus. The caches of this process drop the values tagged with it, and the transport takes the message for the other processes.

Receiving, on every other process:

5. The message bus delivers the tags. Every `authn:` tag of a message becomes one change, once per message; other tags are ignored.
6. The token validation cache and the key cache evict as for a change made on this process.
7. The caches of `@spinajs/cache` hear the same message, so a value tagged with `credentialBusTags(change)` is dropped too.

The listeners of the publishing process hear the message too, so they may be called more than once for one change: in step 2, with the message, and again after the commit when the message was published in a transaction of the database transport. A listener must only evict, or accept a repeated change. A message that other code of the process publishes, such as `cache().invalidate(['authn:key:k-1'])`, is heard as well.

## Configuration

The package has no key of its own.

| Key | Owner | Meaning here |
| --- | --- | --- |
| [`messageBus.transport`](../message-bus/02-transports.md#configuration) | `@spinajs/message-bus` | The transport that carries the changes. Not needed with one transport package. With two, set it: the application does not start without the name, nor with one that is not registered. |
| `authn.token.cache.ttlSeconds`, `authn.keys.cache.ttlSeconds` | `@spinajs/authn-token`, `@spinajs/authn-keys` | How long a process that missed a change can still accept the credential (10 seconds by default). The message bus shortens the usual case; these two values stay the bound. Do not raise them because this package is installed. |

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| Credential change bus | `CredentialChangeBus`, singleton, the last registration | `MessageBusCredentialChangeBus` once this package is imported | `InProcessCredentialChangeBus` (`@spinajs/authn/bus`) | To carry the changes another way, write a [`MessageTransport`](../message-bus/02-transports.md#services-and-extension-points). To replace the bus, register your class with `DI.register(MyBus).as(CredentialChangeBus)` after this package is imported. |

`credentialBusTags` and `readCredentialBusTag` are exported for code that tags cached values or listens on the message bus itself. An `all` change has one tag, `authn:all`. Each change carries only its own tag, so a cached value needs the tag of everything it depends on, and always the one of `all`:

| The value depends on | Tags |
| --- | --- |
| a token | the token, its owner, `all`; for an agent token also the identity of the agent |
| a key | the key, its owner, `all` |
| an identity | the identity, `all` |

```ts sample title="src/credential-tags.ts"
import { credentialBusTags } from '@spinajs/authn-cache';
import type { CredentialChange, KeyRecord, TokenValidation } from '@spinajs/authn/contracts';

const tagsOf = (changes: readonly CredentialChange[]): string[] => [...new Set(changes.flatMap((change) => credentialBusTags(change)))];

/** `identity` is the agent for an agent token, and the owner for every other. */
export function tokenTags({ token, identity }: Extract<TokenValidation, { ok: true }>): string[] {
  return tagsOf([{ kind: 'token', id: token.id }, { kind: 'identity', identity: token.owner }, { kind: 'identity', identity }, { kind: 'all' }]);
}

export function keyTags(key: KeyRecord): string[] {
  return tagsOf([{ kind: 'key', id: key.kid }, { kind: 'identity', identity: key.owner }, { kind: 'all' }]);
}
```

A value that depends on an identity only:

```ts
import { cache } from '@spinajs/cache';
import { credentialBusTags } from '@spinajs/authn-cache';

const tags = [...credentialBusTags({ kind: 'identity', identity: { type: 'user', id } }), ...credentialBusTags({ kind: 'all' })];
await cache().wrap(`profile:${id}`, { ttl: '5m', tags }, load);
```

## Important behaviour

- **The publishing process hears a change first**, before the message leaves, and may hear it again with the message.
- **A publish the message bus refuses does not fail, and is not sent again.** The listeners and the caches of this process heard the change. The failure is counted (`messageBus.publishFailed`) and logged. Other processes evict when their cache TTL ends.
- **Every revocation waits for one publish** (and, the first time, for the transport and the caches to start). A failure never fails the revocation, which is stored before the publish starts.
- **Every process empties both credential caches once when it starts listening.** The credential caches are built at the first token validation or key read and can cache a check before the transport listens, and a change made elsewhere in that moment is not heard here. So the bus delivers `{ kind: 'all' }` to its own listeners as soon as it is sure to hear the others: at most one more store read for each credential checked before, usually none (the first validations in flight then are not stored either). When the transport cannot listen yet, [the message bus tries again](../message-bus/01-publish-and-listen.md#gaps), and the same happens once it listens.
- **A [gap](../message-bus/01-publish-and-listen.md#gaps) empties both credential caches of the process.** The transport reports one when it may have lost messages, for example after it reconnected to Redis. It costs one store read per credential in use, sends nothing, and never makes the process accept a revoked credential.
- **`publish({ kind: 'all' })` reaches every process.** Each empties its credential caches: one store read per credential in use. `revokeTenant` of `@spinajs/authn-token` publishes it.
- **You may revoke inside your own transaction.** `revoke` and the other calls of `DbTokenService` and `DefaultKeyRegistry` publish, and evict in this process again, after the commit of a transaction on the connection of their tables. A rollback publishes nothing.
- **Code that calls `CredentialChangeBus.publish` itself publishes after the commit.** It may publish inside the transaction only when that runs on the connection of [`DbMessageTransport`](../cache-orm/03-tag-log.md#messages-of-the-message-bus): the message then leaves with the commit, and this process evicts again at that moment. Redis, and a transaction on another connection, have no such second delivery. Inside the transaction, a message that cannot be written can also cost your own write: on PostgreSQL the commit throws, on SQLite it succeeds and only the log and `messageBus.publishFailed` tell ([why](../message-bus/02-transports.md#important-behaviour)). The simplest is to always publish after the commit.
- **A revocation during the shutdown reaches the other processes as long as the connection of the transport is open.** The message bus itself [ends after the servers of the application](../message-bus/01-publish-and-listen.md#the-end-of-the-application). With Redis, resolve `RedisCacheConnection` before the server ([Shutdown](../cache-redis/README.md#shutdown)); otherwise the connection closes first, and the revocation is logged and not sent. A publish after that reaches the listeners of this process only, and is logged.

## What a missed change costs

The process that makes a change stops accepting the credential at once. Every other process stops within the delay of the transport, or, when the change does not arrive, when its cached check is older than `authn.token.cache.ttlSeconds` or `authn.keys.cache.ttlSeconds`. A change does not arrive when:

- the transport refused the message or could not start on the publishing process (counted and logged there);
- the transport lost it after it accepted it;
- the revocation was made inside a transaction on the connection of [`DbMessageTransport`](../message-bus/02-transports.md#important-behaviour), its own tables are on another connection, and that transaction rolled back: the revocation is stored, and the message is gone. A transaction that stays open longer than `cache.orm.tagLog.lagWindowMs` can lose the message too. Keep the token and key tables and `cache.orm.tagLog.connection` on one connection, or do not revoke inside a transaction on the other one;
- the publishing process stopped between its write and the publish, or did not import this package;
- the receiving process lost messages of a transport that does not report its gaps.

Changes that revoke nothing are not carried: a user's own password change keeps API and agent tokens, and a status or role change made outside the `@spinajs/users` actions is seen when the cached check expires, in every process.

A process that was not running holds nothing to miss: a stopped process starts with empty caches, and a process that was suspended (a paused VM, a debugger) finds every cached check older than the cache TTL expired by the clock when it resumes.

Nothing of a credential leaves the process: the transport and a shared cache store see only `authn:token:<token id>`, `authn:key:<key id>`, `authn:identity:<type>:<id>` and `authn:all`, never a secret or a hash. Whoever can publish on the message bus can make processes forget cached checks (one store read each), never accept one.

## Related

- [Validation cache](../authn-token/01-token-service.md#validation-cache) and [key cache](../authn-keys/02-key-registry.md#key-cache): what a change evicts.
- [Contracts and packages](../authn/02-contracts-and-packages.md): the `CredentialChangeBus` port.
- [Message bus](../message-bus/README.md): delivery, gaps and transports.
- [`@spinajs/cache`](../cache/README.md): cached values and their tags.
