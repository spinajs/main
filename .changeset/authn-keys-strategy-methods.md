---
"@spinajs/authn-keys": major
---

The steps that key strategies share are methods, so a strategy of your own no longer passes the registry or the nonce store around:

- `usableKey(registry, kid, ctx)` is `this.usableKey(kid, ctx)`, `keyThrottleKeys(kid, ctx)` is `this.throttleKeysOf(kid, ctx)` and `failure(reason)` is `this.failure(reason)`, all on `KeyStrategy`.
- `requireNonceStore` and `nonceKey` are gone. Extend the new `SingleUseKeyStrategy`: it has the `NonceStore` injected, refuses to start without one, and accepts a value once per key with `claimOnce(scope, key, value, expiresAt, ctx)`.
- The type `KeyLookup` is gone.

`JwsAssertionStrategy` and `HttpSignatureStrategy` extend `SingleUseKeyStrategy` and have no getter `nonces`; a subclass reads `this.Nonces`. The keys in the store are as before.
