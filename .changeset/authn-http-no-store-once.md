---
"@spinajs/authn-http": patch
"@spinajs/http": patch
---

The controllers of `@spinajs/authn-http`, except the one of `/.well-known/jwks.json`, declare `@Middleware(NoStore)` instead of setting `Cache-Control: no-store` on each answer. Every answer after the policies now has it, with `Pragma: no-cache`: also a thrown error, `GET /auth/password/policy` and the answer of a rate limit.

`NoStore` of `@spinajs/http` is an `'outer'` middleware. Declared on a controller or in `http.routes.middlewares` it runs before the `@RateLimit` of the route, so a 429 is marked `no-store` too.
