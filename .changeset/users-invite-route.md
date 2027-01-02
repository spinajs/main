---
"@spinajs/users": minor
"@spinajs/users-http": minor
---

An administrator can invite people without mail. `create(data, roles, actor, { inviteLink: true })` of `@spinajs/users` answers the invitation as `Invite: { url, expiresAt, mailed }` instead of having it mailed. `POST /users/:uuid/invite` of `@spinajs/users-http` makes a new link for an account that still waits for its invitation, and voids the one before; `{ "mail": true }` also mails it. The route needs `users:update`, fresh authentication and the credential admin rule (action `password-reset`), and answers `Cache-Control: no-store`. Both need `authn.local.reset.url`; `create()` refuses before it writes anything without it. An installation without mail sets `authn.local.mail.delivery: 'InlineAuthnMailDispatcher'` in every case: with the shipped queue configuration the `PasswordService` refuses to start outside development and test. An invitation mail that is still in the queue voids the link when it is delivered; `create()` with `inviteLink` asks for no mail.
