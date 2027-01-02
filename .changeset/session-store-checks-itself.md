---
"@spinajs/authn": major
"@spinajs/authn-session": major
"@spinajs/authn-http": patch
"@spinajs/authn-testing": major
---

**Breaking:** `checkConfiguration` is gone from `SessionIssuer`, `DefaultSessionIssuer`, `SessionProvider` and `MemorySessionStore`. A session store or issuer of your own that must not run in a deployment reads its settings with `@Config` and throws in its `resolve()`; the login service injects the issuer and the issuer its store, so the boot fails as before. A `checkConfiguration` that stays in your class is not called any more.

`MemorySessionStore` does the same: it refuses outside development and test unless `authn.session.allowMemoryStore` is `true`, now also in a process that resolves the store or the issuer without the login service.

`@spinajs/authn-testing`: `MemorySessionIssuer` loses `checkConfiguration` and the option `memoryBacked`, `BootSpec` loses `sessionStore`, and the rule A24 no longer has the cases about the session store.
