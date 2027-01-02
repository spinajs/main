---
"@spinajs/authn-local": major
"@spinajs/users": major
---

**Breaking:** `authn.local.mail.delivery` holds the class name of a registered `AuthnMailDispatcher`, and it works without `@spinajs/users` too.

- `'queue'` becomes `'QueueAuthnMailDispatcher'` (import `@spinajs/authn-local/queue`; `@spinajs/users` does), `'inline'` becomes `'InlineAuthnMailDispatcher'`. Any other name stops the services that mail with `InvalidOption`.
- Without the setting a server keeps its delivery: the queue with `@spinajs/users`, else inline. An application that imports `@spinajs/authn-local/queue` itself now gets the queue.
- The `spinajs` commands of `@spinajs/users` change in a process that loads only the command files and not `@spinajs/users` itself. With a `PasswordMailer` of your own their mails were sent inline there; now they go to the queue and need a consumer. Outside development and test, with the shipped `authn-mail` route, such a command stops with `InvalidOption`, also `rbac:user-create -p`, which sends no mail; the error names the setting. Configure a real connection, or set `'InlineAuthnMailDispatcher'`.
- An `AuthnMailDispatcher` of your own is registered under its class name, and the setting names it. The class extends `SyncService` now: a `resolve()` of yours calls `super.resolve()`.
- `authnMailDispatcher()` and `checkAuthnMailRouting()` of `@spinajs/users` are gone. `QueueAuthnMailDispatcher` checks the route of `AuthnMailJob` when it is built.
