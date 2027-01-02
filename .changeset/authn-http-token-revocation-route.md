---
"@spinajs/authn-http": major
---

`POST /auth/tokens/revoke` is a route of `AuthnTokensController`. The path, the body and the answers stay; its OpenAPI operationId is `AuthnTokensController_revokeByPlaintext` instead of `AuthnTokenRevocationController_revoke`, so a generated client gets a new method name. `GET /.well-known/jwks.json` takes its `Cache-Control` from the `CacheControl` middleware: `public, max-age=300` as before, `private, max-age=300` for a request with an `Authorization` header, `no-store` on an error.
