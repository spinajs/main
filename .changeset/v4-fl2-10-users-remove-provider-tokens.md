---
"@spinajs/users": patch
---

`ban`, `deactivate` and `deleteUser` remove the user's stored OAuth provider tokens through the registered `ProviderTokenStore`, audited as `provider-token.remove`; `revokeUserProviderTokens` does it alone, to finish an action whose revocation failed.
