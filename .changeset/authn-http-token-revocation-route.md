---
"@spinajs/authn-http": major
---

`POST /auth/tokens/revoke` is a route of `AuthnTokensController`. The path, the body and the answers stay; its OpenAPI operationId is `AuthnTokensController_revokeByPlaintext` instead of `AuthnTokenRevocationController_revoke`, so a generated client gets a new method name. `GET /.well-known/jwks.json` takes its `Cache-Control` from the `CacheControl` middleware. An anonymous request gets `public, max-age=300` as before. A signed-in request (session cookie or valid token) gets `no-store`, as on every other route; an `Authorization` header that signs nobody in gives `private, max-age=300`; an error answer gets `no-store`.
