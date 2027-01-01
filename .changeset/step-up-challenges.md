---
"@spinajs/authn-http": minor
"@spinajs/authn": patch
"@spinajs/authn-webauthn": patch
"@spinajs/authn-testing": minor
---

A mailed code or a security key can step up an active session. `POST /auth/mfa/challenge` takes an active session, and `POST /auth/passkeys/challenge` takes the body `{ "purpose": "mfa" }`; both issue the challenge to the session's own identity. Send the answer to `POST /auth/mfa/step-up`. An impersonation gets 403 `impersonating`. Without `purpose` the passkey route answers as before, a login challenge over an active session included.

- `POST /auth/mfa/challenge` answered 403 `mfa_not_pending` to an active session before.
- The default of `authn.http.rateLimit.mfaChallenge` counts the principal (`by: 'principal'`). A pending session still counts on its own key.
