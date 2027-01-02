---
"@spinajs/authn-token": major
---

The columns of `AccessToken` that can be empty are typed `X | null` instead of optional: `PreviousToken`, `PreviousValidUntil`, `Profile`, `ExpiresAt`, `LastUsedAt`, `Scope`, `RevokedAt`, `LastUsedIp` and `Tenant`. Compare them with `null`, and write `null` to clear one; no cast is needed. The date columns are `DateTime`, not `DateTime<true>`.

`new AccessToken({ Kind })` keeps the kind it gets; before, an unknown one became `pat`. Without a kind it is still `pat`, the default of the column. The package no longer depends on `uuid`.
