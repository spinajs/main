# `@spinajs/authn-cache`

An authn `CredentialChangeBus` on the tag bus of `@spinajs/cache`: a token or key revoked on one process, or an identity
whose tokens were ended, is evicted from the credential caches of every process the tag bus reaches. With
`@spinajs/cache-orm` that is the tag log in the application's own database.

Documentation: [docs/authn-cache](../../docs/authn-cache/README.md).
