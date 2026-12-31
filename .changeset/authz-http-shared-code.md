---
"@spinajs/authz-http": major
"@spinajs/authz-http-admin": major
"@spinajs/authn-http": major
---

Three re-exports and one helper are gone; import what they named from the package that has it.

- `@spinajs/authn-http` no longer exports `signWebhook` and `WEBHOOK_SIGNATURE_HEADER`: import them from `@spinajs/util/crypto`.
- `@spinajs/authz-http-admin` no longer exports `NoStore`: import it from `@spinajs/http`.
- `@spinajs/authz-http` no longer exports `servicePrincipals()` and `ServicePrincipalConfig`: `ServicePrincipalSource` reads the `authz.http.services` entries as the configuration schema leaves them. `attributes` and `authenticated` of `ServiceEntry` are therefore always set.

A service token header that is sent on more than one line is refused now: it presents no token.
