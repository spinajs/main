---
"@spinajs/authn-local": major
---

**Breaking:** the resets and invitations run in a class of their own, `LocalPasswordResetService`.

- A subclass of `LocalPasswordService` that overrides `redeemNow()`, `inviteNow()`, `inviteLinkNow()`, `sendReset()` or `secrets()`, or reads `Secrets`, `Delivery`, `ResetUrl` or `InviteTtlSeconds`, extends `LocalPasswordResetService` instead and registers it: `DI.register(MyPasswordResets).as(LocalPasswordResetService)`. `secrets()` answers at once and no longer a promise.
- `LocalPasswordService.policyContext()` is gone: the similarity rule sees what `IdentityStore.display()` answers, and on a reset the typed login.
- `LocalPasswordService.drain()` is gone: call `AuthnMailRequests.drain()`.
