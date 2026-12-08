# `@spinajs/authn-cache`

An authn `CredentialChangeBus` on the tag bus of `@spinajs/cache`: a token or key revoked on one process, or an identity
whose tokens were ended, is evicted from the credential caches of every process the tag bus reaches: across processes
once a cross-process tag bus is installed (see the docs page).

Documentation: [docs/authn-cache](../../docs/authn-cache/README.md).
