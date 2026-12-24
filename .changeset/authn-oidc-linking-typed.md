---
"@spinajs/authn-oidc": patch
---

`OidcProviders` reads `authn.linking.jit` and `byVerifiedEmail` as the booleans the authn schema delivers. A value written into the configuration at runtime is no longer compared with `true`.
