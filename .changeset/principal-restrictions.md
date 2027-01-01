---
"@spinajs/principal": minor
"@spinajs/idempotency": patch
"@spinajs/cache-http": patch
---

`@spinajs/principal` exports `principalAuthority(principal, delegateKey)`: the parts of a key that hold a principal with its ceiling, delegation, impersonator and companions. `@spinajs/idempotency` and `@spinajs/cache-http` use it instead of a copy each. The scopes of stored idempotency keys do not change.

The key of a reply that `@ResponseCache` stores per principal now holds the tenant the sign-in is bound to (`authn.tenant`). On a `@NoTenant()` route, whose key has no tenant of the request, a user who switched tenant no longer gets the reply computed for the previous one. Stored replies of per-principal routes are computed once more after the upgrade.
