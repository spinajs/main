---
"@spinajs/users-http": major
---

An enrolled user confirms with a second factor before changing their own email. `PATCH /users/:uuid` with a new `Email` for the caller's own account answers 403 `fresh_mfa_required` when the caller is enrolled in a step of `authn.mfa.steps` and verified no second factor within `authn.freshAuth.maxAgeSeconds`, whatever `authn.freshAuth.requireMfa` says.

Breaking: on 403 `fresh_mfa_required` the client asks for the second factor, sends it to `POST /auth/mfa/step-up` and retries; `reauthPassword` does not replace it. A user enrolled in no step needs the recent login or the password, as before. A new `Login` alone and another account's `Email` ask for what they asked before.
