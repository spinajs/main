---
"create-spinajs": patch
---

Apps from `api-orm` and `full` list `lib/app.js` in `system.cli.imports` (`src/config/cli.ts`), so `spinajs migrate-up` and the other commands see the driver, the models and the migrations of every package the app imports. `src/config/db.ts` no longer imports the driver itself.
