---
"@spinajs/authn-oidc": major
---

The link routes call the core's `AccountLinkService`. `OidcAccountLinks`, `CoreOidcAccountLinks` and `OidcLinkResult` are gone. An app that registered its own `OidcAccountLinks` for a rule on top of the core's writes the rule as an `ActionHook` on `authn.link` or `authn.unlink`. The link routes answer 404 when the app has no `IdentityStore`.
