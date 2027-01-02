---
"@spinajs/authn-http": major
---

Every refusal of a route has one body, the problem document that the policies already sent: `{ type, title, status, detail, instance, error }` as `application/problem+json`. Before, a refused body, an unknown id, a conflict and a refused hook answered `{ error, message }` as `application/json`. The status, `error`, `code`, `violations` and `field` stay as they are.

To migrate: a client that shows the text of a refusal reads `detail` instead of `message`; one that compares `error` or `code` changes nothing. A client that checks the content type accepts `application/problem+json`.

Routes and codes that changed:

- `POST /auth/login`, `/auth/code/login`, `/auth/keys/login`, `/auth/passkeys/login`, `/auth/mfa/*`, `/auth/reauth`: none, the login failure body stays as it is.
- `POST /auth/logout`: 403 `action_refused`.
- `POST /auth/code/request`, `/auth/password/reset-request`: 400 `invalid_login`, `invalid_field`.
- `POST /auth/password/reset`, `PATCH /user/password`: 400 `invalid_password`, `password_rejected`, `password_mismatch`, `action_refused`, and `invalid_field` of the change.
- `POST /auth/register`: 400 `invalid_login`, `invalid_email`, `invalid_password`, `password_rejected`, `password_mismatch`, `invalid_field`, `invalid_registration`, `action_refused`.
- `POST /auth/verify`: 400 `invalid_secret`, `invalid_field`.
- `POST /auth/active-role`: 400 `invalid_role`, `invalid_field`; 403 `action_refused`.
- `POST /auth/impersonate`: 400 `invalid_target`, `invalid_field`; `DELETE /auth/impersonate`: 400 `not_impersonating`.
- `/user/sessions`: 404 `session_not_found`; 403 `action_refused`.
- `/user/mfa`: 400 `invalid_field`; 401 `unauthenticated` of a session that has ended; 403 `fresh_auth_required`, `action_refused`; 409 `mfa_enrolled`, `mfa_not_begun`, `mfa_not_enrolled`.
- `/user/tokens`: 400 `invalid_name`, `invalid_expiry`, `invalid_kind`, `invalid_roles`, `invalid_profile`, `invalid_scope`, `invalid_grace`, `invalid_field`; 403 `action_refused`; 404 `token_not_found`.
- `/user/keys`, `POST /auth/keys/challenge`: 400 `invalid_key`, `invalid_kid`, `invalid_name`, `invalid_expiry`, `invalid_scope`, `invalid_proof`, `invalid_purpose`, `invalid_field`; 403 `action_refused`; 404 `key_not_found`; 409 `key_taken`.
- `/user/passkeys`, `POST /auth/passkeys/challenge`: 400 `invalid_response`, `invalid_name`, `invalid_purpose`, `invalid_field`; 403 `action_refused`; 404 `passkey_not_found`; 409 `passkey_taken`.
- `/authn/admin/users/:uuid/*`: 400 `invalid_send_reset`, `invalid_field`; 403 `forbidden`, `protected_role`, `escalation`, `action_refused`; 404 `not_found`.

Two answers keep `{ error, message }`: a 429 `throttled`, and the 503 `challenge_store_full` of `POST /auth/passkeys/challenge`.

These refusals are errors now. http logs each as it logs the refusal of a policy, so a refused body of a public route such as `/auth/register` or `/auth/verify` writes a `warn` line where it wrote none. The `onAfter` of a middleware sees them in `ctx.error`, and a handler of `http.errors.handlers` for `BadRequest` or `Forbidden` is asked for them. The `AuthnError` schema of the OpenAPI document shows the one body.
