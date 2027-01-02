---
"@spinajs/authn-oidc": major
---

One route argument builds the `OidcRequest` of the five OIDC browser routes, in place of up to eight header arguments on each; the length limits and the answers of these routes stay. `OidcLogin` takes the query of a route as an argument of its own: `begin(provider, query, request)`, and `callback`, `beginReauth` and `unlink` alike. `OidcRequest.query` is gone. The back-channel logout has no limit of its own for the length of its `Content-Type` any more. `OidcRequest` has a new optional `ownOrigin`, the origin of the request itself. `OidcLogin` uses it to warn about a flow that starts on another host than `authn.http.publicOrigin`; the controller did this before, also for a start that was refused.
