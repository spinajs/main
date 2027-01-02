---
"@spinajs/authn-session": major
"@spinajs/authn-oidc": patch
---

`@spinajs/authn-session` keeps the settings of the session cookie, `authn.session.cookie`, and no longer the functions that build it.

**Breaking:** gone are `sessionCookie`, `clearSessionCookie`, `sessionCookieName`, `sessionCookieOptions`, `sessionCookieSameSite`, `cookieMaxAge`, `assertSessionCookieSecret`, `appEnvOf`, `SESSION_COOKIE_BASE_NAME`, `PUBLIC_DEFAULT_COOKIE_SECRET` and the types `ISessionCookieConfig`, `ISessionCookieDescriptor` and `SessionCookieFlag`.

- To write, clear or read the cookie, inject `SessionCookies` of `@spinajs/authn-http`. It checks the signing secret when it resolves.
- For the app env, call `authnAppEnv(configuration)` of `@spinajs/authn/env`: it is the function `appEnvOf` called.
- For the public cookie secret, use `HTTP_PUBLIC_COOKIE_SECRET` of `@spinajs/http`.

`@spinajs/authn-oidc` no longer depends on `@spinajs/authn-session`.
