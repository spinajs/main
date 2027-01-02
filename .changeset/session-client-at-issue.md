---
"@spinajs/authn": minor
"@spinajs/authn-session": minor
"@spinajs/authn-http": patch
"@spinajs/authn-oidc": patch
"@spinajs/authn-testing": minor
---

`SessionIssuer.issue(identity, facts, { client })` stores the address and the browser of the client with the new session. `AuthnService` and `AuthnImpersonationService` pass the context of their call, so every login, also one of an application's own route, shows both in `GET /user/sessions` when the context has them.

A `SessionIssuer` of your own stores `opts.client` in `issue` and gives it back from `list`; the session rules of `@spinajs/authn-testing` check it.
