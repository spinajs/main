# Second factor

`WebAuthnMfaStep` (step name `webauthn`) is an `MfaStep`: list `{ name: 'webauthn', service: 'WebAuthnMfaStep' }` in `authn.mfa.steps`. Every credential of the identity counts, its passkeys included. List the step whenever you list `PasskeyStrategy`: passkeys count as a factor only when the step is listed.

The `MfaStep` contract passes strings, so the step speaks JSON:

| Method | Takes | Gives |
| --- | --- | --- |
| `beginEnrolment(id)` | | `{ provisioning }`: `JSON.stringify({ challengeId, options })`, the creation options |
| `confirmEnrolment(id, response)` | `JSON.stringify({ challengeId, response, name? })` | `{ recoveryCodes }`, once |
| `challenge(id)` | | `{ challengeId, options }`: request options allowing only the identity's credentials |
| `verify(id, response)` | `JSON.stringify({ challengeId, response })` for a challenge of `challenge(id)` | `true` once per challenge |

`confirmEnrolment` throws `WebAuthnInvalidResponse` for a response that does not register a new credential of the identity. In a route of your own register the key with `PasskeyService.register`: it takes the same challenge, runs the `authn.passkey.register` hooks and writes the audit entry; see [the recipe](recipes/03-security-key-as-second-factor.md). `verify` answers `false` for a used or expired challenge, another identity's challenge, an unknown credential, a wrong origin, a counter that did not grow, or a recovery code.

Over HTTP, the client asks `POST /auth/passkeys/challenge` with its session cookie and `{ "purpose": "mfa" }` for the challenge (a pending session needs no `purpose`) and sends the JSON above as `code` with step `webauthn`: a pending session to `POST /auth/mfa/verify`, an active one to [`POST /auth/mfa/step-up`](../authn-http/08-login-logout-and-mfa-routes.md#post-authmfastep-up).

The challenge is bound to the identity of the session and has the purpose `mfa`. `verify` refuses a challenge of another identity and one from an anonymous login; `POST /auth/passkeys/login` refuses an `mfa` challenge. An impersonation gets 403 `impersonating`.

A session that signed in with a passkey gets 403 `same_factor` and no challenge: the key is [the factor of its login](../authn/04-mfa-policy-and-steps.md#the-factor-of-the-login), a second key included. To renew `mfaAt` the user signs in with the passkey again, with user verification, or steps up with another factor.

## Recovery codes

Confirmation issues `authn.webauthn.recoveryCodes` codes (`XXXX-XXXX-XXXX-XXXX`), stored as SHA-256. They are in the `RecoveryCodeStore` of `@spinajs/authn/contracts`, one set for each identity that the TOTP step shares: confirming either step replaces it. Without a registered store the confirmation gives no codes, and `regenerateRecoveryCodes` throws `InvalidOperation`. `verifyRecovery` is single use; `regenerateRecoveryCodes` voids the old set and throws `WebAuthnNotEnrolled` without a credential. `disable` removes every credential and the codes. See [Recovery code store](../authn-orm/05-mfa-store.md#recovery-code-store).

## Not yet

The enrolment routes of `AuthnMfaEnrolmentController` serve the TOTP step only; a WebAuthn second factor is enrolled through `/user/passkeys` or `WebAuthnMfaStep` in code.
