---
"@spinajs/authn-testing": major
---

The behaviour rules A03 (password hashing) and A04 (password policy) are removed, with the facet kind `argon2`, the port `hasher`, its type `HasherPort` and the override `authn.local.hasher` of `ConfigOverrides`. In SpinaJS only `@spinajs/authn-local` hashes passwords and applies the policy, and its own tests check both. A `PasswordHasher` or a policy of your own is no longer checked by the kit: test it in your application.
