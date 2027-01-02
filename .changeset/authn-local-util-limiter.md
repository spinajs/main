---
"@spinajs/authn-local": major
---

**Breaking:** the password hasher limits its work with `concurrencyLimiterStrategy` of `@spinajs/util`, and the deferred work of the reset and mail flows runs in `TaskTracker` of `@spinajs/util`. `ConcurrencyLimiter`, `HasherBusy` and `DeferredWork` are gone from `@spinajs/authn-local`.

- `catch` `RateLimiterRejectedException` from `@spinajs/util` instead of `HasherBusy`: a full queue rejects with it. A login still answers `throttled`.
- Read `hasher.stats` (`active`, `queued`, `peak`, `runs`) instead of `hasher.limiter`. The limit itself is `authn.local.hasher.maxConcurrent`.
- Check the numbers you pass to `new Argon2PasswordHasher()` yourself: it no longer refuses a `maxConcurrent` that is no integer of at least 1, nor a `maxQueue` that is negative or no integer, and with a `maxConcurrent` of 0 or `NaN` no operation ever starts. The schema still checks the configuration.
- Use `concurrencyLimiterStrategy` and `TaskTracker` from `@spinajs/util` in place of `ConcurrencyLimiter` and `DeferredWork`.
