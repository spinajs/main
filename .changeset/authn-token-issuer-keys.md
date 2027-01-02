---
"@spinajs/authn-token": major
---

`JwtBearerStrategy` keeps the keys of a `jwksUri` issuer with `IssuerKeys` of `@spinajs/authn/issuer-keys`. The limits stay: one fetch a minute, a set that is at most ten minutes old, a fetch of at most five seconds.

- A published key with a private member, or with `key_ops` other than `['verify']`, is no longer used. A token that names it counts as one with an unknown `kid`.
- The age of a key set is measured by the time of the request (`ctx.now`), like the times in the token.
- Breaking for a subclass: `issuerOf` answers a promise, `remoteOf` answers a function of the header and the time, and `publicKeysOf` is `localOf`.
