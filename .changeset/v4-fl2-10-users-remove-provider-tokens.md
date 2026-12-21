---
"@spinajs/authn": patch
"@spinajs/users": patch
---

`ban`, `deactivate` and `deleteUser` of `@spinajs/users` remove the user's stored OAuth provider tokens through the registered `ProviderTokenStore`, audited as `provider-token.remove`; `revokeUserProviderTokens` does it alone, to finish an action whose revocation failed. `@spinajs/authn` exports `removeProviderTokens` also at `@spinajs/authn/provider-tokens`, which registers no service. With `@spinajs/authn-orm`, run `migrate-up` before you deploy: its store is registered on import, so every ban, deactivation and deletion now reads the `authn_provider_token` table and rejects, with the account state already stored, when the table is missing.
