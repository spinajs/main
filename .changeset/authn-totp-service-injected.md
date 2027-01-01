---
'@spinajs/authn-totp': major
---

`TotpService` gets its dependencies by injection only, and each child container gets a service of its own over the services of that container. Its constructor argument and the type `TotpServiceDeps` are gone. A test that built `new TotpService({ step, sessions, authn, throttle, listeners, maxAgeSeconds })` boots an app instead: `createTestApp` of `@spinajs/testing` with `SessionIssuer`, `AuthnService`, `AuthnThrottle` and the listeners registered, and `authn.freshAuth.maxAgeSeconds` in `config`.
