---
"@spinajs/orm": patch
---

`FilesystemMigrationSource` imports a migration found at the same path, relative to its directory and without the extension, in more than one default migration directory once, from the first directory whose copy imports. A project run with both `src/migrations/X.ts` and `lib/migrations/X.js` on disk no longer loads two classes of one name, so neither the DI's `SPINAJS_DI_SAME_NAME` warning nor the ORM's "two different migration classes" warning fires for them. Directories configured in `system.dirs.migrations` are all imported as before, so a name shared by two folders an operator named is still reported. New protected member: `FilesystemMigrationSource.migrationsExportedBy()`.
