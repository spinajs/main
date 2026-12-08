---
"@spinajs/authn": minor
"@spinajs/session-provider-db": patch
"@spinajs/session-provider-redis": patch
"@spinajs/session-provider-dynamodb": patch
---

The db, Redis and DynamoDB session stores read a stored `Subject` and impersonator with `parsePrincipalKey` instead of a local reader. A principal text `principalKey` never writes, such as a type with a bare `%` (`user%x:admin`), used to read as a live principal that its own revocation (which filters on `user%25x:admin`) could never match; such a `Subject` now reads as absent and such an impersonator as expired. `@spinajs/authn/contracts` re-exports `parsePrincipalKey` from `@spinajs/principal`.
