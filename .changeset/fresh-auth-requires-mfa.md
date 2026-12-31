---
"@spinajs/authn": minor
"@spinajs/authn-http": minor
"@spinajs/users-http": patch
---

`authn.freshAuth.requireMfa` (off by default) makes fresh authentication ask for a recent second factor as well. With it on, the `FreshAuth` policy, `assertFreshAuth` and the framework's own sensitive routes answer 403 `fresh_mfa_required` when the caller is enrolled in an MFA step and verified no second factor within the allowed age: the client asks for the second factor, sends it to `POST /auth/mfa/step-up` and retries. 403 `fresh_auth_required` still means the password. A user enrolled in no step keeps the login-age rule. `FreshAuthCheck.needsMfa()` is the same test for code. Under the key `DELETE /user/passkeys/:id` asks for it too.
