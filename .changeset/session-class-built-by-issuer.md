---
"@spinajs/authn": major
"@spinajs/authn-session": patch
"@spinajs/authn-http": patch
"@spinajs/authn-testing": patch
---

**Breaking:** `resolveSession` is gone from `@spinajs/authn/contracts`. `DefaultSessionIssuer.restore()` builds the class registered as `Session` itself, with the same checks: an app registers its class as before. Code that called `resolveSession(container, session)` uses what `restore()` returned.

A `SessionIssuer` of your own must return a `Session` from `restore()`, as its type says: `AuthnMiddleware`, the socket session source and `AuthnImpersonationService` no longer turn a plain object into one. Build it with `container.resolve(Session, [{ handle, identity, facts, data }])`.

`AuthnImpersonationService` and `SessionSocketPrincipalSource` lose the protected field `Container`, which nothing in them reads any more.
