# `@spinajs/authn-cache`

An authn `CredentialChangeBus` on `@spinajs/message-bus`: a token or key revoked on one process, or an identity whose
tokens were ended, is evicted from the credential caches of every process the message bus reaches: across processes once
a transport package is installed (see the docs page).

Documentation: [docs/authn-cache](../../docs/authn-cache/README.md).
