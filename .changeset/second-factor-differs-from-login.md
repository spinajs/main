---
"@spinajs/authn": major
"@spinajs/authn-http": major
"@spinajs/authn-testing": minor
---

A second factor is another factor than the one the session signed in with, for a pending login and for a step-up. `AuthnService.completeMfa` and `stepUp` refuse the step whose `name` is the login's `method` (audit reason `same_factor`), and `FakeAuthnService` does the same. After a login with a mailed code that is `email-code`, after a passkey login `webauthn`. A recovery code passes after any login.

- `MfaRequired`, `POST /auth/mfa/challenge` and the step taken when `POST /auth/mfa/verify` or `/auth/mfa/step-up` names none leave that step out. `POST /auth/passkeys/challenge` for a second factor answers 403 `same_factor` to a session that began with a passkey.
- Breaking: a user steps up after a code login with TOTP, a security key or a recovery code, and after a passkey login with another factor or by signing in with the passkey again.
- Breaking: with `email-code` in `authn.mfa.policy.methods`, a user whose only step is the mailed code cannot finish a code login, and signs in with the password. `webauthn` in that list works the same way.
- A strategy and a step of your own that check the same factor need the same name: the `method` of the outcome is the `name` of the step.
