---
"@spinajs/orm": patch
---

`FilesystemMigrationSource` takes the default of `system.dirs.migrations` from the `system` schema of `@spinajs/configuration` instead of its own `[]`.
