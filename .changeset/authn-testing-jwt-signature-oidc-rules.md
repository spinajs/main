---
"@spinajs/authn-testing": major
---

The behaviour rules `A16` (JWT bearers), `A18` (HTTP signatures) and `A27` (OIDC login) are removed, with the facet kind `jwt`, the type `JwtIssuerOverride`, the case configuration `authn.jwt.issuers`, the type `IdTokenTamper` and the third argument of `OidcPort.authorize`. In SpinaJS only `@spinajs/authn-token`, `@spinajs/authn-keys` and `@spinajs/authn-oidc` ran one rule each, and their own tests check the same. Your own JWT, HTTP signature or OIDC strategy is no longer checked by these rules; `runStrategyConformance` still covers what every strategy owes. A case has no `prepare` step any more: `Prepared` and `PrepareKit`, `CaseKit.prepared` and a function as `config` are gone.
