---
"@spinajs/throttle": major
"@spinajs/authn": major
"@spinajs/authn-orm": major
---

`StoreAuthnThrottle`, its entry `@spinajs/authn/store-throttle` and `DbAuthnThrottle` are gone: `AuthnThrottle` counts in whatever `ThrottleStore` the application uses.

To migrate:

- Inject `AuthnThrottle` where you injected or built `DbAuthnThrottle`. To clean up its rows, call `purge()` of `DbThrottleStore` from `@spinajs/throttle/db`.
- A subclass of `StoreAuthnThrottle` becomes a `ThrottleStore`. Limits come from `authn.throttle` only; the constructor arguments for limits are gone.
- Import `BackoffParams`, `ThrottleFlowParams` and `ThrottleParams` from `@spinajs/authn/contracts`; `@spinajs/authn-orm` exported them for the constructor of `DbAuthnThrottle`.
- `checkThrottleParams` is gone from `@spinajs/authn/env`: the configuration schema checks the limits at boot.
- `Throttle` has no option `keyId`. The id of a row is always `<flow>|<kind>|<value>`.
