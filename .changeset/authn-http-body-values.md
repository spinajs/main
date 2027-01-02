---
"@spinajs/authn-http": patch
---

Some refused bodies get another answer, or count where they did not:

- An `expiresAt` of `POST /user/tokens` or `POST /user/keys` that is no valid instant (a leap second, a lower-case `t` or `z`, a space for the `T`, an offset without minutes or of 24 hours and more) answers 400 `invalid_expiry` before the password check. A caller without a recent login got 403 `fresh_auth_required` or the login failure first. It also answers before the fields that are checked after it, and on `PATCH /user/tokens/:uuid` before a malformed id.
- A `confirmPassword` that differs from `password` answers 400 `password_mismatch` also when the body has an unknown field (`POST /auth/password/reset`, `PATCH /user/password`, `POST /auth/register`), a malformed `login` or `secret` (reset) or a malformed `oldPassword` (change).
- On `POST /auth/password/reset` and `POST /auth/register` a `confirmPassword` that differs now counts in the throttle of the client's ip address (flows `reset` and `register`), as every refused body does. Over the limit it gets the answer of a throttled request instead of 400. A form that compares the two passwords itself never sends such a body.
