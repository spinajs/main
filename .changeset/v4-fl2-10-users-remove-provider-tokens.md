---
"@spinajs/authn": patch
"@spinajs/users": patch
---

`ban`, `deactivate` and `deleteUser` of `@spinajs/users` remove the user's stored OAuth provider tokens through the registered `ProviderTokenStore`, audited as `provider-token.remove`; `revokeUserProviderTokens` does it alone, to finish an action whose revocation failed. `@spinajs/authn` exports `removeProviderTokens` also at `@spinajs/authn/provider-tokens`, which registers no service.
