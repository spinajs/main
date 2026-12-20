---
"@spinajs/authn-orm": patch
---

Adds `DbProviderTokenStore`, the `ProviderTokenStore` of `@spinajs/authn` over the new table `authn_provider_token` (migration `AuthnProviderToken_2026_12_19_00_00_00`): OAuth refresh and access tokens encrypted at rest under `authn.providerTokens.encryptionKey`, with compare-and-set writes on a version that never repeats, also across `remove`.
