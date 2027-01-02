---
"@spinajs/authn-http": major
"@spinajs/authn-oidc": major
---

`AuthnLogoutExtension.afterLogout(session, req)` is now `afterLogout(session, ctx, origin)`: the `AuthnContext` of the request and the app's origin take the place of the raw request. `origin` is `authn.http.publicOrigin`, else the origin of the request, with its forwarded headers read only through a trusted proxy, and `undefined` when that is no valid origin. Change the signature of your own extensions and drop the code that reads the origin.

`OidcLogoutExtension` loses the protected `originOf` and `PublicOrigin`, and a `Host` longer than 2048 characters is no longer a special case.
