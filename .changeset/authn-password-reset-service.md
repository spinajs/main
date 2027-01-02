---
"@spinajs/authn": major
"@spinajs/authn-local": major
"@spinajs/authn-http": major
"@spinajs/authn-testing": major
"@spinajs/users": major
"@spinajs/users-http": major
---

**Breaking:** resets and invitations have a contract of their own, `PasswordResetService` of `@spinajs/authn/contracts`, and importing `@spinajs/authn-local` registers its implementation, `LocalPasswordResetService`.

- **An application with its own `PasswordService` registers a `PasswordResetService` too: `DI.register(MyPasswordResets).as(PasswordResetService)`.** `authn-http` mounts the four password routes, `GET /auth/password/policy` and `PATCH /user/password` included, only while both are registered. With one missing they answer 404, and the start logs `Controller AuthnPasswordController is not mounted`. Without a `PasswordResetService` and with `authn.http.registration.notifyExisting` on, the default, a registration for a taken address mails nobody and logs the warning `A registration mail could not be requested`. When `@spinajs/authn-local` is loaded, directly or through `@spinajs/users`, its `LocalPasswordResetService` runs the resets, the invitations and the account-exists mail until the application registers its own.
- `requestReset()`, `redeemReset()`, `invite()`, `inviteLink()` and `notifyAccountExists()` move from `PasswordService` and `LocalPasswordService` to the new service, and all five are required. Resolve or inject `PasswordResetService` to call them.
- A subclass of `LocalPasswordService` that overrides one of them extends `LocalPasswordResetService` instead. `assertInviteLinkUrl()` is there too.
- A child container that registers `LocalPasswordService` over stores of its own registers `LocalPasswordResetService` too, or a reset writes to the stores of the root.
- `create()` and `requestEmailChange()` of `users` throw `InvalidOption` without a `PasswordResetService`; `create()` with a password does not need one. `POST /users/:uuid/invite` of `users-http` answers 404 without one.
- A harness of the `authn-testing` behaviour rules returns the service as the port `passwordReset`.
