---
"@spinajs/authn-testing": patch
"@spinajs/authn": patch
---

Adds `MemoryProviderTokenStore`, an in-memory `ProviderTokenStore`, and `runProviderTokenStoreConformance`, the conformance suite every provider token store must pass; `ProviderTokenRecord.version` is documented to never repeat for an identity and provider, also after `remove`.
