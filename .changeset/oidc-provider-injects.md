---
"@spinajs/authn-oidc": major
---

`OidcProvider` gets its HTTP client and nonce store from the container. Create it with `container.resolve(OidcProvider, [options, relaxed])`, or take the one of the app from `OidcProviders.strategy(name).provider`.

`OidcProvider.complete()` returns `{ external, idToken? }` instead of the subject alone, and no longer takes an object to fill. `idToken` is there when the provider has `logout.storeIdToken` on.

Removed: `exchangeCode` with `CodeExchange`, and `fetchUserinfo`, which are protected methods of `OidcProvider` now, and `OidcStateStore`: the provider uses the `NonceStore` of `@spinajs/authn`.
