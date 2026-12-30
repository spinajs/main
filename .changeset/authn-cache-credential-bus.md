---
"@spinajs/authn-cache": minor
---

New package `@spinajs/authn-cache`: `MessageBusCredentialChangeBus`, an authn `CredentialChangeBus` on `@spinajs/message-bus`, selected by importing the package. A revoked token or key, or an identity whose tokens were ended (a password reset, a deactivation, a deletion, a ban), is evicted from the credential caches of every process the message bus reaches, within the delay of the transport instead of the 10-second cache TTL. The cache TTL stays the bound for a change that does not arrive. A process that may have missed messages, at its start or after a reconnect, drops every cached check once.

- Import a transport package too. `@spinajs/cache-orm` sends the messages through the database, `@spinajs/cache-redis` over Redis. With both, set `messageBus.transport` to `DbMessageTransport` or `RedisMessageTransport`: the application does not start without it, nor with a name that is not registered. With no transport package it starts, and changes stay in the process.
- With Redis ACLs, the user of `cache.redis` needs the channel `<keyPrefix>messages`.
- `publish({ kind: 'all' })` reaches every process, and `revokeTenant()` of `@spinajs/authn-token` uses it.
- A publish that fails is logged and counted as `messageBus.publishFailed`. It never fails the revocation.
- A listener of the bus may be called more than once for one change.

The caches of `@spinajs/cache` hear the same messages. `credentialBusTags` gives the tags for a cached value: use those of everything the value depends on, and of `all`. For a token these are the token, its owner and, for an agent token, the agent; for a key the key and its owner.

```ts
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
