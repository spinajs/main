---
"@spinajs/authz-orm": patch
---

`DbDecisionLog` resolves the Orm it writes with, as `DbDecisionAudit` does, so its first batch is stored also when nothing else resolved the Orm before. An application with pending migrations, where nothing else resolved the Orm, used to start: resolving `DbDecisionLog` now throws `PendingMigrationsException`, which names the command to run, `npx spinajs migrate-up`.
