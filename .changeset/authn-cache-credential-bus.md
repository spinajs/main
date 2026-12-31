---
"@spinajs/authn-cache": minor
---

New package `@spinajs/authn-cache`: `MessageBusCredentialChangeBus`, an authn `CredentialChangeBus` on `@spinajs/message-bus`, selected by importing the package. A revoked token or key, or an identity whose tokens were ended (a password reset, a deactivation, a deletion, a ban), is evicted from the credential caches of every process the message bus reaches, within the delay of the transport instead of the 10-second cache TTL. The cache TTL stays the bound for a change that does not arrive. A process that may have missed messages, at its start or after a reconnect, drops every cached check once.

- Import a transport package too. `@spinajs/cache-orm` sends the messages through the database, `@spinajs/cache-redis` over Redis. With both, set `messageBus.transport` to `DbMessageTransport` or `RedisMessageTransport`: the application does not start without it, nor with a name that is not registered. With no transport package it starts, and changes stay in the process.
- With Redis ACLs, the user of `cache.redis` needs the channel `<keyPrefix>messages`.
- `publish({ kind: 'all' })` reaches every process, and `revokeTenant()` of `@spinajs/authn-token` uses it.
- A publish that fails is logged and counted as `messageBus.publishFailed`. It never fails the revocation.
- A listener of the bus may be called more than once for one change.

The caches of `@spinajs/cache` hear the same messages. `credentialBusTags` gives the tags for a cached value; `docs/authn-cache/README.md` lists the ones it needs.
