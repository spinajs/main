---
"@spinajs/authn-oidc": patch
---

An app with a provider in `authn.oidc.providers` and no registered `NonceStore` refuses to boot with an `InvalidOption` that names the provider and `DbNonceStore` of `@spinajs/authn-orm`. Until now it booted, and every callback, which claims its state in that store, failed: a sign-in answered the ordinary login failure with nothing in the log, and only a link callback logged a `TypeError`. An app with no configured provider still boots without one.
