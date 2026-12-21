---
"@spinajs/authn-oidc": patch
---

A login, link or re-authentication whose account is banned, deactivated or deleted while it runs leaves no stored provider token: `ProviderTokenKeeper` saves nothing for an account that is not active, and reads the account state again after the save, which costs one more `IdentityStore.status` call per kept token set.
