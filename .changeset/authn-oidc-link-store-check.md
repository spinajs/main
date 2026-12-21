---
"@spinajs/authn-oidc": patch
---

An app with a provider in `authn.oidc.providers` and no `IdentityLinkStore` refuses to boot with an `InvalidOption` that names the provider and `DbIdentityLinkStore` of `@spinajs/authn-orm`. Until now it booted, and every sign-in through the provider answered the ordinary login failure with nothing in the log. As with `NonceStore`, the check also covers a process that has a provider configured but never serves a callback. An app with no configured provider still boots without one.
