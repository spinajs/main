---
"@spinajs/authn-token": major
---

`JwtBearerStrategy` keeps the keys of a `jwksUri` issuer with `IssuerKeys` of `@spinajs/authn/issuer-keys`. The limits stay: one fetch a minute, a set that is at most ten minutes old, a fetch of at most five seconds.

- A published key is used only when its `key_ops`, if it has them, are exactly `['verify']`. Before, a list that also held another use was accepted. An issuer that signs with such a key has to publish it without `key_ops` or with that one.
- A published RSA key under 2048 bits is left out of the set. Before, the check of the signature refused it; the answer stays `invalid_credentials`.
- The age of a key set is measured by the time of the request (`ctx.now`), like the times in the token.
- Breaking for a subclass: `issuerOf` answers a promise, `remoteOf` answers a function of the header and the time, and `localOf`, which takes the place of `publicKeysOf`, answers a function that finds the key and no list. The entries of `issuers` have `keyFor` in place of `keys`.
