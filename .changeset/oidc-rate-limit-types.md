---
"@spinajs/authn-oidc": patch
---

The type `OidcConfig` accepts `rateLimit.link` and `rateLimit.reauth`. The schema and the routes already read both; a typed configuration that set one did not compile.
