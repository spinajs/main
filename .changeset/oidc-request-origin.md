---
"@spinajs/authn-oidc": major
---

The OIDC routes and the OIDC logout take the origin of a request from `@spinajs/http`, as the CSRF guards do. The own copy of that code is gone.

Removed: `requestOrigin`, `checkedRequestOrigin`, `OriginFacts` and `OIDC_ORIGIN_HEADER_MAX`. Use `OidcProviders.originsOf(req)`, which gives the origin for the default redirect URI and the request's own, or `parseOrigin(requestOrigin(req, requestProxyTrust(req)))` of `@spinajs/http`.

The routes no longer limit the length of single request headers (2048 characters for `Host`, `X-Forwarded-Proto` and `X-Forwarded-Host`, 16384 for the others). Node refuses a request whose headers together pass 16 KiB. A `Host` that is no origin still answers 400 `E_OIDC_ORIGIN`, and forwarded headers still count only from a trusted proxy.

An `http` origin outside development and test is now also logged when the logout reads it, once per process as before.
