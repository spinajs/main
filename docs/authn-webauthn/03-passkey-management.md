# Passkey management

`WebAuthnPasskeyService` implements `PasskeyService` from `@spinajs/authn/contracts`. The routes of `AuthnPasskeyController` (`@spinajs/authn-http`) call it for the caller's own session only.

| Route | Needs | Answers |
| --- | --- | --- |
| `POST /auth/passkeys/challenge` | nothing: a login challenge. `{ purpose: 'mfa' }` with a session, or a pending session: an MFA challenge for its identity | `{ challengeId, options }`; for `mfa` 401 `unauthenticated` without a session, 403 `impersonating` for an impersonation |
| `POST /auth/passkeys/login` | `{ challengeId, response }` | the login answer |
| `POST /user/passkeys/options` | a full session, fresh auth (`reauthPassword` when stale), a recent second factor of an enrolled caller | `{ challengeId, options }` for `navigator.credentials.create()` |
| `POST /user/passkeys` | as the options route; `{ challengeId, response, name? }` | `{ id, name, transports, createdAt, lastUsedAt }`; 403 `action_refused` when a hook refuses |
| `GET /user/passkeys` | a full session | the caller's passkeys, oldest first |
| `DELETE /user/passkeys/:id` | a full session, a recent second factor of an enrolled caller | `null`; 404 `passkey_not_found` for any id that is not the caller's; 403 `action_refused` when a hook refuses |

The routes are off (the 404 of a path no route serves (see [Route groups](../authn-http/07-route-groups.md#how-it-works))) while no `PasskeyService` is registered or `authn.strategies` lists no strategy for `webauthn` credentials. A token or key caller gets 403 `session_required`, an impersonation 403 `impersonating`, a stale session without the password 403 `fresh_auth_required`.

The two registration routes and the delete route answer a caller enrolled in a step of `authn.mfa.steps` without a [recent second factor](../authn/09-fresh-authentication.md#another-second-factor-for-an-enrolled-identity) 403 `fresh_mfa_required`; the client steps up and retries. The first passkey of a user without any factor needs the login alone. List `WebAuthnMfaStep` whenever you list `PasskeyStrategy`: passkeys count as a factor only then.

A user who lost their only key and has no recovery code cannot add or delete one alone: remove it for them from your own support code, with `PasskeyService.remove(id, credentialId, ctx)`.

A passkey login without user verification (PIN or biometrics) is no second factor, and the passkey cannot step up [the login it made](../authn/04-mfa-policy-and-steps.md#the-factor-of-the-login). An account whose only credential is such a passkey therefore needs one of these before it adds or removes a factor: a passkey login with user verification, another login method, or a recovery code. An application that allows passkeys only should ask for user verification: `authn.webauthn.userVerification: 'required'`.

## Registration

`registrationOptions(id, ctx)` asks for a discoverable credential (`residentKey: 'required'`), with `attestation: 'none'`, the identity's id as the WebAuthn user id and its existing credentials excluded. `register(id, { challengeId, response, name? }, ctx)` answers `{ ok: true, passkey }`, or `{ ok: false, code }`:

- `invalid_response`: a used, expired or foreign challenge, a wrong origin or an attestation that does not verify (HTTP 400 `invalid_response`);
- `duplicate`: the credential is registered already (HTTP 409 `passkey_taken`).

A refused attempt uses its challenge up.

Once the attestation verifies, the `authn.passkey.register` [action hooks](06-action-hooks.md) run before the credential is stored. `remove(id, credentialId, ctx)` runs the `authn.passkey.revoke` hooks before it removes the credential. A hook refusal throws `ActionRefused` (`ActionHookFailed` for a failed hook) and changes nothing.

## Audit

`passkey.register` (success and failure) and `passkey.remove` events, with the identity. A hook refusal is a failure with the reason `hook:<code>` or `hook_error`. No event carries a challenge, a public key or an attestation.
