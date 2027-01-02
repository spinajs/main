---
"@spinajs/authn": major
"@spinajs/authn-testing": major
"@spinajs/authn-http": patch
"@spinajs/authn-keys": major
"@spinajs/authn-local": major
"@spinajs/authn-orm": patch
"@spinajs/authn-totp": major
---

`AuthnThrottle` moved from `@spinajs/authn/contracts` to the new entry `@spinajs/authn/throttle`; the root entry exports it as before. It builds its keys itself: `ipKey(ctx)` is the `ip` key of the client and `identityKeys(id, ctx)` the keys of the `mfa` and `reauth` flows, both with the prefix of `http.throttle.ipv6Prefix`.

To migrate:

- Import `AuthnThrottle` from `@spinajs/authn/throttle`.
- `ipKey(ctx, prefix)`, `identityThrottleKeys(id, ctx, prefix)` and `ipv6PrefixOf` are gone: call `throttle.ipKey(ctx)` and `throttle.identityKeys(id, ctx)`. The entry `@spinajs/authn/ip-key` is gone: import `throttleIp` and `DEFAULT_IPV6_PREFIX` from `@spinajs/util`.
- A throttle of your own extends `AuthnThrottle`. The start refuses one without `ipKey`, `identityKeys` or `peek`, such as a plain object from a factory. `peek` is part of the contract; `PeekableThrottle` and `canPeek` are gone. Answer `clean: false` when unsure.
- `AuthnThrottle.checkConfiguration` is gone: a throttle that cannot run throws in its constructor or when its injected services start.
- The metric `authn.throttle.db` is a `span` with `durationMs`, like `authn.authenticate`; it was a `value`.
- `timedThrottle` is gone. `ipv6Prefix` is no longer a dependency of `DefaultKeyRegistry`, `LocalPasswordService`, `TotpService` and `FakeAuthnService`.
- In tests, a throttle built with `new` extends `FakeThrottle` of `@spinajs/authn-testing`, which takes the prefix as an argument. `RecordingThrottle` records `peeks`.
