---
"@spinajs/authn-token": minor
---

`AccessToken` has the query scopes `live()`, `ofOwner()`, `inTenant()`, `byHash()` and `dueForDeletion()`.

`DbTokenService.deleteExpired` removes the expired and revoked tokens with one `DELETE` instead of pages of 500 ids. On a large table that was never swept the first run holds its locks longer.

`DbTokenService.revokeRow(id, now)`, which a subclass can override, answers a boolean and no longer takes an owner and a tenant.
