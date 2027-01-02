---
"@spinajs/authn-local": major
"@spinajs/users": major
---

**Breaking:** `authn.local.mail.delivery` holds the class name of a registered `AuthnMailDispatcher`, and it works without `@spinajs/users` too.

- `'queue'` becomes `'QueueAuthnMailDispatcher'` (import `@spinajs/authn-local/queue`; `@spinajs/users` does), `'inline'` becomes `'InlineAuthnMailDispatcher'`. Any other name stops the services that mail with `InvalidOption`.
- Without the setting nothing changes: the queue with `@spinajs/users`, else inline. An application that imports `@spinajs/authn-local/queue` itself now gets the queue.
- An `AuthnMailDispatcher` of your own is registered under its class name, and the setting names it. The class extends `SyncService` now: a `resolve()` of yours calls `super.resolve()`.
- `authnMailDispatcher()` and `checkAuthnMailRouting()` of `@spinajs/users` are gone. `QueueAuthnMailDispatcher` checks the route of `AuthnMailJob` when it is built.
