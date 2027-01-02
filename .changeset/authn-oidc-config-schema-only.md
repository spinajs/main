---
"@spinajs/authn-oidc": patch
---

`authn.oidc` is checked by the configuration schema only: the providers no longer re-check the redirects, `clockSkewSeconds` and the provider linking and logout switches, and `providers.<name>.logout` defaults to `{}` in the schema.
