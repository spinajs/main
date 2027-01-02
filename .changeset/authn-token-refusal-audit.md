---
"@spinajs/authn": minor
"@spinajs/authn-token": minor
"@spinajs/authn-testing": patch
---

The `token.use` failure event of an API token names the token and its owner: `data` is `{ token, kind }` with the token's public id, and `identity` is the owner. An unknown token has neither, and the answer to the caller is the same as before. A strategy passes this to the event in the new optional field `audit` of a refused `StrategyOutcome`, `{ identity?, data? }`, which `TokenService.validate` answers for a token it found. The `TokenService` conformance suite accepts a refusal with or without it, and `FakeAuthnService` writes it into its event.
