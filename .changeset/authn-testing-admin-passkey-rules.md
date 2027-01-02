---
"@spinajs/authn-testing": major
---

The behaviour rules `A25` (credential admin routes) and `A33` (passkeys) are removed, with the ports `actors`, `targetGuard` and `webauthn` of `Harness`, their types `ActorsPort` and `WebAuthnPort`, and the route builders `admin...` and `passkey...` of `HttpRoutes`. In SpinaJS only the routes of `@spinajs/authn-http` ran them, and its own tests check the same. What you put behind those routes is no longer checked by the kit. With a `CredentialAdminRule` of your own, test that it refuses an admin without the right, a target with more rights and a protected target. With a passkey service or a passkey store of your own, test that a challenge is taken once and that a removed passkey no longer logs in. `SoftAuthenticator` stays for your own passkey tests.
