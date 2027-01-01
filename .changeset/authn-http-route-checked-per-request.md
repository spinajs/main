---
"@spinajs/authn-http": major
---

The credential admin routes are mounted only while a `CredentialAdminRule` is registered at start, and the registration route only while an `IdentityRegistrar` is. Without one they are not in the OpenAPI document of `@spinajs/http-swagger`. The admin routes for the password, MFA and token reset still check on each request that the service they use is registered, and the registration route that `users.registration.enabled` is on; they answer the default 404 of an unknown path, also in an app that replaces `NotFoundMiddleware`.

`major`: a rule or registrar registered after the server started switches its group on after a restart; 3.x asked on each request.
