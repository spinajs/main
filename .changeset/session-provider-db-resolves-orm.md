---
"@spinajs/session-provider-db": patch
---

`DbSessionStore` injects the `Orm`. Before, a script or job that resolved only the session issuer or the store failed on its first call, because nothing had resolved the `Orm`. An application with pending migrations now fails when the store is built, with `PendingMigrationsException`, and not at the first request: run `npx spinajs migrate-up` as a deploy step.

An application that migrates itself does so before it resolves the session store, the session issuer or anything that uses them: see `docs/orm/31-running-migrations.md`.
