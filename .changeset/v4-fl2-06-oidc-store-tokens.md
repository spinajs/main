---
"@spinajs/authn-oidc": patch
---

A provider with an `access` block keeps the captured token set in `ProviderTokenStore` after a login (success and `mfa_required`), a link and a re-authentication, through `ProviderTokenKeeper` and `ProviderTokenLoginHook` (first among the `after` hooks of `authn.login.identified`), audited as `provider-token.store`; boot fails without a registered store. Adds `normaliseScopes`, `missingScopes` and `widensOnRefresh`.
