---
"@spinajs/authn-testing": major
---

The cases of A16 give the issuer its keys in the configuration (`authn.jwt.issuers[].keys`). Only the cases about an unknown `kid` and about an algorithm that is not allowed start a key server and set `jwksUri`. `JwtIssuerOverride` has `keys`, and `jwksUri` is optional: a harness that reads `jwksUri` itself must also take `keys`. Each refused token comes after one that the same configuration accepts. New helper `jwkOf(key)`.
