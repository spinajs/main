---
"create-spinajs": patch
---

Apps from `api-orm` and `full` list `lib/app.js` in `system.cli.imports` (`src/config/cli.ts`), so `spinajs migrate-up` and the other commands see the driver, the models and the migrations of every package the app imports. `src/config/db.ts` no longer imports the driver itself.

The `full` template's hourly schedule declares `@SystemTask(reason)` (doctor rule `AUTHZ009`), the app depends on `@spinajs/util` for it, and reset and invite mails are delivered inline, since the app has no queue and the default connection of `@spinajs/queue` drops every job.
