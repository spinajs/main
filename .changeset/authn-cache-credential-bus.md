---
"@spinajs/authn-cache": minor
---

New package `@spinajs/authn-cache`: `TagBusCredentialChangeBus`, an authn `CredentialChangeBus` on the tag bus of `@spinajs/cache`, selected by importing the package. A revoked token or key, or an identity whose tokens were ended (a password reset, a deactivation, a deletion, a ban), is evicted from the credential caches of every process the tag bus reaches, within the tag bus delay instead of the 10-second cache TTL. The cache TTL stays the bound for a change that does not arrive. Each change also bumps `authn:<credential tag>` in the cache stores; `credentialBusTags` gives those tags for cached values that depend on a credential.
