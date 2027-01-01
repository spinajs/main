---
"@spinajs/authn-token": major
---

`DbTokenService` has no constructor argument any more: it always publishes its events to the `AuthnAudit` of its container. A test that passed an `AuthnAuditor` registers it `as(AuthnAudit)` in a child container, registers the service there too, and resolves it from there.

The protected field `Auditor` and the protected method `runHooked` are gone. A subclass that called `runHooked` calls `runHookedAction(this.Hooks, ...)` of `@spinajs/authn/hooks`.
