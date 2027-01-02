---
"@spinajs/authn": minor
---

New entry `@spinajs/authn/issuer-keys`. `IssuerKeys` keeps the signing keys that a token issuer publishes as a JSON Web Key Set: one load for requests that arrive together, a new load for an unknown `kid` at most once a minute, and a choice whether an old set is used while the issuer is down. `usableJwk` tells whether a published or configured key may verify signatures. The entry brings no JOSE library and no HTTP client; the caller hands in both.

`@spinajs/authn/contracts` exports `PRIVATE_JWK_MEMBERS`, the members that only a private or symmetric key has.
