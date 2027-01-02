# Credential changes on every process

Each process keeps checked tokens and public keys in memory for a few seconds: the [validation cache](../authn-token/01-token-service.md#validation-cache) and the [key cache](../authn-keys/02-key-registry.md#key-cache). When a token or a key is revoked, or all tokens of an identity are, the process that did it sends a tag over the [message bus](../message-bus/README.md). Every process that hears the tag drops what it has cached under it.

Use this page to run more than one process, and to tag your own cached values, so that a revocation drops them too. Sessions are not cached, so they need nothing from it.

## How it works

1. `DbTokenService` or `DefaultKeyRegistry` stores the change and evicts its own cache at once.
2. After the commit, also of a transaction you opened, it evicts again and publishes one tag with `MessageBus.publish`.
3. The transport of the message bus carries the tag to the other processes.
4. The validation cache, the key cache and the caches of [`@spinajs/cache`](../cache/README.md) drop every entry that has the tag.

Without a transport package the tag stays in the process, which is enough for an application with one process. For more, import [`@spinajs/cache-orm`](../cache-orm/03-tag-log.md#messages-of-the-message-bus), which sends through the database, or [`@spinajs/cache-redis`](../cache-redis/02-message-transport.md):

```ts
import '@spinajs/cache-redis';
```

Every process needs the import, workers and CLI commands that revoke (`authn:key-revoke`, `authn:token-delete`) included. The `spinajs` bin does not run your entry file: list a module with the import in `system.cli.imports`.

## Tags

| Tag | Made by | Published when |
| --- | --- | --- |
| `authn:token:<id>` | `credentialTag('token', id)` | A token is revoked, rotated or updated |
| `authn:key:<kid>` | `credentialTag('key', kid)` | A key is revoked |
| `authn:identity:<type>:<id>` | `identityTag({ type, id })` | `revokeAllFor` ended the tokens of an identity: a password reset, a ban, a deletion |
| `authn:all` | `ALL_CREDENTIALS_TAG` | `revokeTenant` ended the tokens of a tenant |

`@spinajs/authn/contracts` exports the functions, the constant and `AUTHN_TAG_PREFIX` (`authn:`). A message carries only the tag of the change itself, so a cached value needs the tag of everything it depends on, and always `authn:all`:

| The value depends on | Tags |
| --- | --- |
| a token | the token, its owner, `authn:all`; for an agent token also the identity of the agent |
| a key | the key, its owner, `authn:all` |
| an identity | the identity, `authn:all` |

## Examples

### Drop a cached value with the credentials of a user

```ts sample
import { ALL_CREDENTIALS_TAG, identityTag } from '@spinajs/authn/contracts';
import { cache } from '@spinajs/cache';

/** Cached for five minutes, or until the tokens of the user are revoked. */
export async function cachedSummary(userUuid: string, load: () => Promise<string>): Promise<string> {
  const tags = [identityTag({ type: 'user', id: userUuid }), ALL_CREDENTIALS_TAG];
  return await cache().wrap(`account-summary:${userUuid}`, { ttl: '5m', tags }, load);
}
```

### Make every process read an identity again

Your own code can publish a tag, for example after it changed the status of an account outside the actions of `@spinajs/users`:

```ts sample
import { identityTag } from '@spinajs/authn/contracts';
import { DI } from '@spinajs/di';
import { MessageBus } from '@spinajs/message-bus';

/** Call it after the new status is stored and committed. */
export async function statusChanged(userUuid: string): Promise<void> {
  const bus = await DI.resolve(MessageBus);
  await bus.publish([identityTag({ type: 'user', id: userUuid })]);
}
```

## Configuration

| Key | Owner | Meaning here |
| --- | --- | --- |
| [`messageBus.transport`](../message-bus/02-transports.md#configuration) | `@spinajs/message-bus` | The transport that carries the tags. Not needed with one transport package; with two, the application does not start without it. |
| `authn.token.cache.ttlSeconds`, `authn.keys.cache.ttlSeconds` | `@spinajs/authn-token`, `@spinajs/authn-keys` | How long a process that missed a change can still accept the credential (10 seconds by default). Do not raise them because a transport is installed. |

## Important behaviour

- **The process that revokes refuses the credential first.** It evicts its own cache before it asks the bus, so a slow transport, one that refuses the message, or a bus that has ended changes nothing there.
- **A publish that fails does not fail the revocation, and is not sent again.** It is logged with the tag, and counted as `messageBus.publishFailed` when the transport refused it.
- **Every revocation waits for one publish**, and the first one for the transport and the caches to start.
- **A [gap](../message-bus/01-publish-and-listen.md#gaps) empties both caches of the process**, and so does the moment it starts to listen. It costs one more read per credential in use, and a validation that is running then is not cached.
- **A rollback publishes nothing.** You may revoke inside your own transaction on the connection of the token and key tables. Code that calls `MessageBus.publish` itself does so after the commit.
- **During a shutdown** a revocation reaches the other processes as long as the connection of the transport is open. With Redis, resolve `RedisCacheConnection` before the server; see [Shutdown](../cache-redis/README.md#shutdown).
- **Nothing secret leaves the process.** A tag holds an id, never a secret or a hash. Whoever can publish on the bus can make processes forget a cached check, never accept one.

## What a missed change costs

The process that makes a change stops accepting the credential at once. Every other process stops within the delay of the transport, or, when the change does not arrive, when its cached check is older than `authn.token.cache.ttlSeconds` or `authn.keys.cache.ttlSeconds`. A change does not arrive when:

- the transport refused or lost the message, or the publishing process has no transport;
- the publishing process stopped between its commit and the publish;
- it was made inside a transaction on the connection of [`DbMessageTransport`](../message-bus/02-transports.md#important-behaviour), while the token and key tables are on another connection, and that transaction rolled back or stayed open longer than `cache.orm.tagLog.lagWindowMs`. Keep the tables and `cache.orm.tagLog.connection` on one connection.

A change that revokes nothing is not sent: a user's own password change keeps the API tokens, and a status change outside the actions of `@spinajs/users` is seen when the cached check expires, unless your code publishes the tag.

## Related

- [Issuing and revoking tokens](../authn-token/01-token-service.md) and [Key registry](../authn-keys/02-key-registry.md): what publishes, and what is cached.
- [Publish and listen](../message-bus/01-publish-and-listen.md): delivery, gaps and the end of the bus.
- [Contracts and packages](02-contracts-and-packages.md): the entry points of `@spinajs/authn`.
