---
"@spinajs/authn-token": major
---

`AccessToken` has the query scopes `live()`, `ofOwner()`, `inTenant()`, `byHash()` and `dueForDeletion()`.

`DbTokenService.deleteExpired` removes the expired and revoked tokens with one `DELETE` instead of pages of 500 ids. On MySQL in its default isolation level the statement locks every row it reads, live tokens too, so a request that is due to write the last use of its token waits until the sweep ends. Run `authn:token-delete-expired` in a quiet hour.

`DbTokenService.revokeRow(id, now)`, which a subclass can override, answers a boolean and no longer takes an owner and a tenant.
