---
"@spinajs/authn-oidc": minor
---

One route argument builds the `OidcRequest` of the five OIDC browser routes, in place of up to eight header arguments on each; the length limits and the answers stay. `OidcRequest` has a new optional `ownOrigin`, the origin of the request itself. `OidcLogin` uses it to warn about a flow that starts on another host than `authn.http.publicOrigin`; the controller did this before, also for a start that was refused.
