---
"@spinajs/authn-oidc": patch
---

Adds `ProviderTokens` and `ProviderTokenBroker`, which hand out a fresh provider access token per user and provider (`accessToken`, `dropAccessToken`, `remove`) with one refresh for parallel calls, a revocation only of the row version a refused refresh read, and `ConsentRequired` (409 `consent_required` with a consent URL); plus `ProviderAccessToken`, `principalIdentity` and `ProviderTokensRefused`.
