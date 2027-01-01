---
"@spinajs/authn-http": major
---

Most optional route groups decide with `@MountWhen` at start whether they exist: role switch, impersonation, password, mailed codes, address verification, API tokens, keys, JWKS, MFA enrolment and passkeys. The routes of a group whose service is not registered are not mounted and are missing from the OpenAPI document of `@spinajs/http-swagger`.

`major`: a service registered after the server started, or a changed `authn.mfa.steps`, `authn.mfa.policy.service`, `authn.keys.*.audience` or `authn.strategies`, switches its group on or off after a restart; 3.x asked on each request. With a `PasskeyService` registered, an `AuthnService` that cannot be built (no `IdentityStore`, `PrincipalFactory` or `SessionIssuer`, a failed secret check) stops the start; 3.x failed the passkey requests and every login. The same holds for the `MfaPolicy` of an app with an `MfaEnrolmentService` of its own that injects no `AuthnService`; with `@spinajs/authn-totp` the start already stopped. An open route (password reset, login by code, key or passkey, token revocation, address verification, JWKS) has no policy any more and carries `@Public()` with a reason.
