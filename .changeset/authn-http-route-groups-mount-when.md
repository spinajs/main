---
"@spinajs/authn-http": major
---

Most optional route groups decide with `@MountWhen` at start whether they exist: role switch, impersonation, password, mailed codes, address verification, API tokens, keys, JWKS, MFA enrolment and passkeys. The routes of a group whose service is not registered are not mounted and are missing from the OpenAPI document of `@spinajs/http-swagger`.

`major`: a service registered after the server started, or a changed `authn.mfa.steps`, `authn.mfa.policy.service`, `authn.keys.*.audience` or `authn.strategies`, switches its group on or off after a restart; 3.x asked on each request. A service that the `MfaPolicy` or `AuthnService` needs and nobody registered stops the start when an `MfaEnrolmentService` or a `PasskeyService` is registered. An open route (password reset, login by code, key or passkey, token revocation, address verification, JWKS) has no policy any more and carries `@Public()` with a reason.
