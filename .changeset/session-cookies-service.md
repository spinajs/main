---
"@spinajs/authn-http": major
"@spinajs/authn-oidc": major
---

One service, `SessionCookies` of `@spinajs/authn-http`, writes and reads the session cookie for every route, for `AuthnMiddleware`, for the socket session source and for the CSRF guard. Name, flags and signature of the cookie are the same as before.

**Breaking:** `authnSessionCookie(config, handle)` and `authnClearedSessionCookie(config)` are gone. Inject the service and call `set(handle)` or `clear()`:

```ts
@Autoinject(SessionCookies)
protected Cookies!: SessionCookies;
```

`SessionSocketPrincipalSource` loses the protected method `sessionId()`; `AuthnMiddleware`, `SessionSocketPrincipalSource`, `CsrfOriginGuard` and `OidcController` lose the protected fields that held the cookie settings. To change how the cookie is read or written, register your own class as `SessionCookies`.

In `@spinajs/authn-oidc`, `OidcLoginDeps.sessionCookie` returns an `ICookie` of `@spinajs/http`, and `OidcAnswer.cookies` holds these beside the flow cookies.

`AuthnMiddleware` also accepts the `s:` form of the cookie when the cookie parser of the app has no secret, as the sockets do. The signature is verified with `http.cookie.secret` in both.
