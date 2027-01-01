---
"@spinajs/throttle": minor
"@spinajs/util": major
"@spinajs/http": major
"@spinajs/authn": major
"@spinajs/authn-orm": major
---

New package `@spinajs/throttle`: one place that counts attempts and requests. `Throttle`, `KeyedBackoff` and `MemoryThrottleStore` moved there from `@spinajs/util`, and the `ThrottleStore` of `@spinajs/http` became the same class: one store now keeps the growing waits of logins (`attempt`, `peek`, `succeed`) and the windows of `@RateLimit` and `http.throttle` (`increment`). `backoffDelayMs`, `BackoffParams` and `throttleIp` stay in `@spinajs/util`.

- `throttle.service` names the store. Unset, the only registered store is used, or the only one besides `MemoryThrottleStore`; with several the start stops and names them. Before, the last registered one won. A store registered as a value or by a factory without a name cannot be chosen and stops the start: register a class or a named function.
- `throttle.maxRows` and `throttle.resetAfterSeconds` size `MemoryThrottleStore`. Its windows are bounded now: past `throttle.maxRows` the oldest is forgotten, with a warning.
- A store hashes every id and key itself, so `@RateLimit({ key })` may return a session id or an email as it is.
- The boot refuses an unknown key under `throttle`, so an application with a section of its own by that name renames it.

To migrate:

- Import `Throttle`, `KeyedBackoff`, `MemoryThrottleStore`, `ThrottleStore` and their types from `@spinajs/throttle`. `IThrottleHit` of `@spinajs/http` is `ThrottleWindow`.
- A store of your own extends `ThrottleStore` with all four methods; `increment` returns a promise, and `peek` answers `clean` with an allowed verdict. Only for rate limits? Extend `MemoryThrottleStore` and override `increment`.
- `new MemoryThrottleStore({ ... })` takes no options: let the container build it, and override `createTable(flow)` for other limits.
