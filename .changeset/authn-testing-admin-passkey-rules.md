---
"@spinajs/authn-testing": major
---

The behaviour rules `A25` (credential admin routes) and `A33` (passkeys) are removed, with the ports `actors`, `targetGuard` and `webauthn` of `Harness`, their types `ActorsPort` and `WebAuthnPort`, and the route builders `admin...` and `passkey...` of `HttpRoutes`. In SpinaJS only the routes of `@spinajs/authn-http` ran them, and its own tests check the same. Admin or passkey routes of your own are no longer checked by the kit. `SoftAuthenticator` stays for your own passkey tests.
