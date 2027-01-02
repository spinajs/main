---
'@spinajs/authn': major
'@spinajs/authn-testing': minor
'@spinajs/authn-http': patch
'@spinajs/authn-oidc': patch
---

`AuthnService.reauthenticateSession(session, credentials, ctx)` re-authenticates and moves the session to a new id with a
fresh `authenticatedAt`. It throws `SessionEnded` when the session ends meanwhile. `POST /auth/reauth` and `GET /auth/oidc/:provider/reauth` use it.

Breaking: a class of your own that extends `AuthnService` must implement the method.
