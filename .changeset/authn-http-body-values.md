---
"@spinajs/authn-http": patch
---

Two refused bodies get another answer, both 400 as before for the same fault alone:

- An `expiresAt` of `POST /user/tokens` or `POST /user/keys` that is no valid instant (a leap second, a lower-case `t` or `z`, a space for the `T`, an offset without minutes or of 24 hours and more) answers 400 `invalid_expiry` before the password check. A caller without a recent login got 403 `fresh_auth_required` or the login failure first.
- A `confirmPassword` that differs from `password` answers 400 `password_mismatch` also when the body has an unknown field (`POST /auth/password/reset`, `PATCH /user/password`, `POST /auth/register`), a malformed `login` or `secret` (reset) or a malformed `oldPassword` (change).
