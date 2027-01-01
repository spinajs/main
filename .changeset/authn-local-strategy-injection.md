---
"@spinajs/authn-local": major
---

**Breaking:** the two login strategies, the email code step and the password expiry job take their collaborators and settings from the container only. `LocalPasswordStrategyDeps`, `LocalPasswordStrategyLog`, `EmailCodeStrategyDeps`, `EmailCodeMfaStepDeps`, `PasswordExpirationJobDeps` and the constructor arguments are gone.

- Resolve `LocalPasswordStrategy`, `EmailCodeStrategy`, `EmailCodeMfaStep` and `PasswordExpirationJob` instead of calling `new` with your own collaborators. In a test, register your fakes in `createTestApp({ scope: 'child' })` of `@spinajs/testing`.
- A subclass reads the injected properties instead of the accessors that are gone: `Identities`, `Passwords`, `Hasher` and `Log` of `LocalPasswordStrategy`; `Ages`, `Passwords`, `Service`, `Log`, `Enabled` and `MaxAgeDays` of `PasswordExpirationJob`. `rehash()` takes `(id, password, verified)`: it uses `this.Hasher` and no longer gets a hasher. `check()` of `LocalPasswordStrategy` is part of `verify()`.
- A login answers `throttled` only when the password hasher itself is busy. An identity or password store that throws `RateLimiterRejectedException` fails the login like any other store error.
