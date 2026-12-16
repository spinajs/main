---
"@spinajs/privacy": minor
---

CLI commands and the relation graph of the manifest. `graphFromManifest(manifest)` reads the cascade-plan graph from `app.manifest.json` as `graphFromOrm` reads it from the ORM, without nullability. `spinajs privacy:plan <subjectType>` prints a subject type's plan from the manifest (a key into deleted rows shows as "check nullability"), `privacy:export <subjectType> <id> [--out file] [--force]` a subject's export (a new file, readable by its owner only), and `privacy:erase <subjectType> <id> [--dry-run] [--allow-unreachable] [--yes]` erases (without `--yes` it prints the plan and writes nothing; a failed erasure prints its report as JSON on stderr and exits 1). With `@spinajs/tenancy` the commands take `--tenant <id>` / `--all-tenants <reason>`. `@spinajs/manifest` is a new dependency, `@spinajs/cli` an optional peer.
