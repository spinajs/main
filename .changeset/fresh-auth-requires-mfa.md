---
"@spinajs/authn": minor
"@spinajs/authn-http": major
"@spinajs/users-http": patch
---

An enrolled user confirms with a second factor before getting another one. `POST /user/mfa`, `POST /user/mfa/confirm`, `POST /user/mfa/recovery-codes`, `POST /user/passkeys/options`, `POST /user/passkeys` and `DELETE /user/passkeys/:id` answer 403 `fresh_mfa_required` when the caller is enrolled in a step of `authn.mfa.steps` and verified no second factor within `authn.freshAuth.maxAgeSeconds`.

- Breaking: an enrolled user needs a recent second factor on these routes; `reauthPassword` does not replace it. On 403 `fresh_mfa_required` the client asks for the second factor, sends it to `POST /auth/mfa/step-up` and retries. The first factor of a user needs the login or the password, and a user without an authenticator steps up with a mailed code, a security key or a recovery code.
- `authn.freshAuth.requireMfa` (off by default) asks for the same everywhere fresh authentication is asked: the `FreshAuth` policy, `assertFreshAuth` and the framework's own sensitive routes. 403 `fresh_auth_required` still means the password. A user enrolled in no step keeps the login-age rule. The key needs an entry in `authn.mfa.steps`; without one the configuration is refused.
- `FreshAuthCheck.lacksRecentMfa()` is the first test for code of your own that enrols a factor or issues recovery codes, `FreshAuthCheck.needsMfa()` the second, under the key.
