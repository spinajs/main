---
"@spinajs/authn": major
"@spinajs/authn-orm": major
"@spinajs/authn-testing": patch
"@spinajs/authn-totp": patch
"create-spinajs": patch
---

`AuthnThrottle` is one class over the `ThrottleStore` of `@spinajs/throttle`, one per container. Only the store differs between an application with one process and one with many: `throttle.service` picks it, for logins and rate limits alike. With `@spinajs/authn-orm` imported that is `DbThrottleStore`, as before.

To migrate:

- Delete `authn.throttle.service`. In place of `'DbAuthnThrottle'` set `throttle.service: 'DbThrottleStore'` or leave it unset; in place of `'MemoryAuthnThrottle'` set `throttle.service: 'MemoryThrottleStore'`. The rate limits then count in that store too.
- Move `authn.throttle.maxRows` and `authn.throttle.resetAfterSeconds` to `throttle.maxRows` and `throttle.resetAfterSeconds`. The boot refuses the three old keys.
- `MemoryAuthnThrottle`, `MemoryThrottleOptions`, `pickAuthnThrottle`, `AUTHN_THROTTLE_SERVICE`, `ThrottleConfig`, `DEFAULT_THROTTLE_PARAMS`, `DEFAULT_THROTTLE_MAX_ROWS`, `checkThrottleMaxRows` and `ThrottleParams.resetAfterSeconds` are gone. `DbAuthnThrottle` goes with them: see the note on `StoreAuthnThrottle`.
- A throttle of your own that keeps its counts elsewhere becomes a `ThrottleStore`. One that changes what an attempt does extends `AuthnThrottle` and is registered with `@Injectable(AuthnThrottle)`; it needs no name in the configuration.
- A test that replaces the throttle binds it to `AuthnThrottle`.
- The warning about a full table moves from the log `authn-throttle` to `throttle`. Change a log rule or an alert on the old name.
- `npx spinajs authn:mfa-reset` starts the store too. With `DbThrottleStore` it needs `throttle.secret` in production, as the application does.
