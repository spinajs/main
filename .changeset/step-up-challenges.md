---
"@spinajs/authn-http": minor
"@spinajs/authn": patch
"@spinajs/authn-testing": minor
---

A mailed code or a security key can step up an active session. `POST /auth/mfa/challenge` and `POST /auth/passkeys/challenge` take an active session and issue the challenge to its own identity; send the answer to `POST /auth/mfa/step-up`. An impersonation gets 403 `impersonating` from the first route and an anonymous login challenge from the second.

- `POST /auth/mfa/challenge` answered 403 `mfa_not_pending` to an active session before.
- `POST /auth/passkeys/challenge` used to give an active session a login challenge. A page that offers a passkey login to a browser that is still signed in has to log out first.
- The default of `authn.http.rateLimit.mfaChallenge` counts the principal (`by: 'principal'`). A pending session still counts on its own key.
