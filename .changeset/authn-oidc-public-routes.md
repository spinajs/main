---
"@spinajs/authn-oidc": patch
---

The routes of `OidcController` carry `@Public(reason)`, as the login routes of `@spinajs/authn-http` do. An app with `authz.http.unguardedRoutes: 'throw'` no longer refuses to boot because it mounts them, and `'warn'` no longer lists them. The mark checks nothing: the link and reauth routes still refuse a request without an active session, and now document `@security cookieAuth`.
