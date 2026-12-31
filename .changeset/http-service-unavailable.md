---
"@spinajs/http": minor
"@spinajs/telemetry": major
"@spinajs/authn-http": patch
---

`@spinajs/http` has the reply `ServiceUnavailable`: 503 with the given body, and a page of its own for a browser. It extends `Ok`, so an action declared `Promise<Ok<T>>` may return it.

Breaking: `@spinajs/telemetry` no longer exports `ServiceUnavailable`. Import it from `@spinajs/http`.

`@spinajs/authn-http`: the 503 of `POST /auth/passkeys/challenge` shows a browser the page of a 503. The JSON answer is the same.
