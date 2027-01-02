---
"@spinajs/authn-testing": major
---

The HTTP cases of A13 and A17 read the answers that the routes of `@spinajs/authn-http` document: `tokenList()` must answer a JSON array, `keyChallenge()` an object with `id`, `nonce` and an ISO 8601 `expiresAt`. They searched the body for anything of that kind before, so a changed answer passed. An own HTTP layer with other bodies converts them in `HttpPort.send`.
