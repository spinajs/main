---
'@spinajs/authn': major
'@spinajs/authn-http': major
'@spinajs/authn-webauthn': patch
---

`PasskeyChallengesFull` is a `CodedHttpException` with status 503 and the code `challenge_store_full`, so a route of your own that lets it through answers 503 as well.

`POST /auth/passkeys/challenge` answers the full store with a problem document: read `code` instead of `error`. The status, `Cache-Control: no-store` and `Retry-After: 30` are the same. `@spinajs/http` logs each refusal as an error; the controller no longer logs one warning of its own.
