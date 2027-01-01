---
"@spinajs/authn": major
"@spinajs/authn-token": major
"@spinajs/authn-keys": major
---

A revoked token or key, and an identity whose tokens were ended, go to the other processes over the `MessageBus` of `@spinajs/message-bus`. With `@spinajs/cache-orm` or `@spinajs/cache-redis` imported, every process hears them; the package `@spinajs/authn-cache` is gone.

Removed from `@spinajs/authn`: the entry `@spinajs/authn/bus`, `CredentialChangeBus`, `CredentialChange`, `InProcessCredentialChangeBus` and `credentialChangeTags`. To migrate:

- Code that called `CredentialChangeBus.publish({ kind: 'identity', identity })` injects `MessageBus` and calls `publish([identityTag(identity)])`. Use `credentialTag('token', id)` and `credentialTag('key', kid)` for a token and a key, and `ALL_CREDENTIALS_TAG` for all of them, all from `@spinajs/authn/contracts`. `publish()` rejects when a transport refuses the message.
- Code that called `CredentialChangeBus.subscribe(listener)` calls `MessageBus.subscribe(({ tags }) => ..., onGap)`. The tags of other packages arrive too; the ones of authn start with `authn:`.
- `credentialTag` and `identityTag` moved from `@spinajs/authn/bus` to `@spinajs/authn/contracts`, and their text now starts with `authn:`.
- `bus` in `DefaultKeyRegistryDeps` is a `MessageBus`.
- An application with two transport packages sets `messageBus.transport`.
