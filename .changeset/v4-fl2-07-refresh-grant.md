---
"@spinajs/authn-oidc": patch
---

Adds `refreshTokens(http, grant)`, the OAuth2 refresh token grant against a provider's token endpoint, and `OidcGrantRefused` with `grantRefusalOf(status, json)` for a provider's refusal (its `error` and Entra's `error_codes`, never `error_description` or a token).
