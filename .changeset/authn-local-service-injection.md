---
"@spinajs/authn-local": major
---

**Breaking:** `LocalPasswordService` takes its collaborators and settings from the container only. `LocalPasswordServiceDeps` and the constructor argument are gone.

- Resolve the service instead of `new LocalPasswordService(deps)`. In a test, register your fakes in `createTestApp({ scope: 'child' })` of `@spinajs/testing`; the password service page of the docs has an example.
- A subclass reads the injected properties instead of the accessors that are gone: `Identities`, `Passwords`, `Hasher`, `Mailer`, `Policy`, `Throttle`, `Audit`, `Log`, `Verifier`, `AddressChange`, `RevokeTokens`, `ResetUrl`, `ResetTtlSeconds`, `InviteTtlSeconds`, `VerifyUrl`, `VerifyTtlSeconds` and `EmailCodeTtlSeconds`. To replace one, register yours for its contract.
- `secrets()` and `tokens()` answer at once and no longer a promise, and `assertRevocable()` throws at once. `runHooked()` is gone: call `runHookedAction(this.Hooks, ...)` of `@spinajs/authn/hooks`.
