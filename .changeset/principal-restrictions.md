---
"@spinajs/principal": minor
"@spinajs/idempotency": patch
"@spinajs/cache-http": patch
---

`@spinajs/principal` exports `principalRestrictions(principal)`, which names what limits a principal (`'ceiling'`, `'delegation'`, `'impersonation'`, `'companions'`), and `principalAuthority(principal, delegateKey)`, the parts of a key that hold them. `@spinajs/idempotency` and `@spinajs/cache-http` use them instead of a list of their own. The scopes of stored idempotency keys do not change.

The key of a reply that `@ResponseCache` stores per principal now holds the tenant the sign-in is bound to (`authn.tenant`), so two sessions of one user in two tenants have entries of their own. Stored replies of per-principal routes are computed once more after the upgrade.
