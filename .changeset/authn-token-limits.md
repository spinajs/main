---
'@spinajs/authn-token': major
---

`TokenLimits` holds the rules on the name, kind, roles, scope and expiry of a token. `DbTokenService` injects it. To change a rule, extend `TokenLimits` and register the class with `@Injectable(TokenLimits)`.

A subclass of `DbTokenService` that overrides `ownerHolds` or reads `Roles`, `MaxTtlDays` or `AgentMaxTtlMinutes` moves that code to a subclass of `TokenLimits`. `recordOf(token, owner)` is now `token.toRecord(owner)` on `AccessToken`, which also has `expiry()` and `secretEndsAt(hash, now)`.
