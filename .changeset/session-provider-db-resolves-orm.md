---
"@spinajs/session-provider-db": patch
---

`DbSessionStore` injects the `Orm`. Before, every call of the store failed when nothing else had resolved the `Orm` first, and at shutdown the clean-up of expired sessions could run on a closed connection. An application with pending migrations now fails when the store is built, with `PendingMigrationsException`, and not at the first request: run `npx spinajs migrate-up` as a deploy step.

An application that migrates itself calls `resolveMigrationTool()` and `migrate()` before it resolves the session store, the session issuer or anything that uses them; after the store the call is refused. See `docs/orm/31-running-migrations.md`.
