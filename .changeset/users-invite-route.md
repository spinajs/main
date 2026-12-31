---
"@spinajs/users": minor
"@spinajs/users-http": minor
---

An administrator can invite people without mail. `create(data, roles, actor, { inviteLink: true })` of `@spinajs/users` answers the invitation as `Invite: { url, expiresAt, mailed }` instead of having it mailed. `POST /users/:uuid/invite` of `@spinajs/users-http` makes a new link for an account that still waits for its invitation, and voids the one before; `{ "mail": true }` also mails it. The route needs `users:update`, fresh authentication and the credential admin rule (action `password-reset`), and answers `Cache-Control: no-store`. Both need `authn.local.reset.url`; `create()` refuses before it writes anything without it. An invitation mail that is still in the queue voids the link when it is delivered: on an installation without mail, use `create()` with `inviteLink`, or set `authn.local.mail.delivery: 'inline'` before you combine `POST /users` with the route.
