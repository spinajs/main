---
"@spinajs/authn-oidc": patch
---

`entra` preset: `tenant: 'organizations'` signs in many directories; `OidcIssuerTenants` admits them; the signing key's issuer is checked against the token's `iss`.
