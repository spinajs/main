---
"@spinajs/authn-oidc": major
---

`OidcLogin` returns the responses of `@spinajs/http`, so an app that serves the routes itself returns them from its action. `OidcAnswer`, `FlowCookie` and `oidcFailure` are gone; `flowCookie()` and `clearFlowCookie()` return `ICookie`, and `OidcThrottledResponse.answerFor()` a `Response`. Status codes, JSON bodies, cookies and `Cache-Control: no-store` stay. A client that prefers HTML now gets the error page of `@spinajs/http` for the 400 of a malformed origin and for the 403, 404 and 409 of the link routes, as on other routes. Two more small changes come with it: the 204 and the errors 400, 403, 404 and 409 answer 406 to an `Accept` header the server cannot produce, and the empty 404 and the empty 200 of the back-channel logout carry `Content-Type: application/json`.
