---
"@spinajs/authn-http": major
"@spinajs/authn-testing": major
"@spinajs/authz-convert": patch
---

The CSRF guard has one set of settings, `http.csrf`. The deprecated `authn.http.csrf` is gone: a set key stops every start of the http server, also with `http.csrf.enabled: false` and in an app with no route that needs the guard. The `InvalidOption` names the key that replaces each one. `authn:check-config` does not report the key. Move `enabled` to `http.csrf.enabled` and `allowedOrigins` to `http.csrf.allowedOrigins`; delete `unauthenticatedRoutes`, since every request of a browser is checked.

`assertSameSiteNoneProtected` and the type `SameSiteNoneCheck` are gone from `@spinajs/authn-http`: `CsrfOriginGuard` makes the check when it is built.

The behaviour rule A22 of `@spinajs/authn-testing` sets `http.csrf` in `ConfigOverrides`. A harness that applies overrides reads the key there. The `cors-empty` finding of `@spinajs/authz-convert` names `http.csrf.allowedOrigins`.
