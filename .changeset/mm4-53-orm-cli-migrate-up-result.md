---
"@spinajs/orm-cli": minor
---

From the 3.x merge-up (#933): `MigrateUpCommand.execute()` resolves with `IMigrateUpResult`: the applied migrations of the shared run, `tableCheckError` when db.StrictTableCheck finds a model without its table, and `placements` with the placements' report when tenant schemas were migrated. A caller that runs the command in-process reads the result instead of `process.exitCode`; the bin's messages and exit code do not change.
