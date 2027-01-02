---
"@spinajs/authn": minor
"@spinajs/authn-session": minor
"@spinajs/authn-http": patch
"@spinajs/authn-testing": minor
---

`rotate`, `elevate`, `reissue` and `set` of `SessionIssuer` throw `SessionEnded` of `@spinajs/authn/contracts` for a session that ended meanwhile. It is an `AuthenticationFailed`, so a route answers 401 without catching anything. `AuthnService.principalOf` throws it too when the session of the result is gone. The role switch and the re-authentication no longer answer 401 for every other `InvalidOperation`, which hid a programming error.

`DefaultSessionIssuer` threw `InvalidOperation('Unknown or expired session')` there, and `AuthnService.principalOf` threw an `InvalidOperation` for a session that is gone: change code that catches either. A `SessionIssuer` of your own throws `SessionEnded` as well; the session rules of `@spinajs/authn-testing` check it.
