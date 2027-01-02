---
'@spinajs/authn': major
'@spinajs/authn-http': major
'@spinajs/authn-webauthn': patch
'@spinajs/http': minor
---

`PasskeyChallengesFull` is a `CodedHttpException` with status 503 and the code `challenge_store_full`, so a route of your own that lets it through answers 503 as well.

`POST /auth/passkeys/challenge` answers the full store with a problem document: read `code` instead of `error`. The status, `Cache-Control: no-store` and `Retry-After: 30` are the same. The log gets one error line a minute, with the number of the lines left out, from a `RateLimitFilter` in the configuration that `@spinajs/authn-http` ships. Before, it was one warning until the store had room again.

The line that `@spinajs/http` logs for an error has the `code` of the answer as a field, so a log filter can select it.
