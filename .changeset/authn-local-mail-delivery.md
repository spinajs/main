---
"@spinajs/authn-local": major
"@spinajs/users": patch
---

**Breaking:** the mails of `@spinajs/authn-local` have services of their own.

- `AuthnMailDelivery` issues the secret and sends the mail: call `deliver(request)` on it instead of on `LocalPasswordService`. It was a function type; write `(request: AuthnMailRequest) => Promise<boolean>` for that. `authnMailDeliveryOf()` is gone: resolve or inject `AuthnMailDelivery`.
- `AuthnMailRequests` hands a mail request to the `AuthnMailDispatcher`. A command that sends an invite waits with `AuthnMailRequests.drain()`, and a shutdown waits for the same work, at most 10 seconds.
- `InlineAuthnMailDispatcher` takes its delivery and its log from the container and has no constructor arguments. Resolve it instead of calling `new`.
- A subclass of `LocalPasswordService` no longer has `Mailer`, `Codes`, `VerifyUrl`, `Dispatcher`, `deliver()`, `dispatchMail()`, `issueTo()`, `issueFor()`, `recipient()`, `spend()` and `mailInviteLink()`. Register a subclass of `AuthnMailDelivery` or `AuthnMailRequests` to change how mails are made or sent.
- These classes and `EmailCodes` are built once per container that resolves them, with the stores and the mailer registered there.
- `authnMailDispatcher()` of `@spinajs/users` may answer a promise.
- An application with its own `PasswordService` needs no `deliver()` any more for `AuthnMailJob` to work.
