---
"@spinajs/authn-oidc": major
---

`OidcProviders` builds the options of each provider itself. To check an `authn.oidc` value, resolve `OidcProviders` with it and read `strategy(name).provider.options`, see the page on provider configuration.

Removed: `buildOidcOptions`, `BuildOidcOptionsExtra`, `OidcOptions`, `OidcProviders.options` and the member `source` of `OidcProviderOptions`. The redirects are at `authn.oidc.redirects`. `OidcThrottledResponse.answerFor(req, config)` no longer takes the providers.

New: `GENERIC_PRESET`, what a provider configured by its `issuer` alone starts from.
