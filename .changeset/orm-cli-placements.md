---
"@spinajs/orm-cli": minor
---

`migrate-up` migrates the placements a registered `PlacementMigrations` asks for (with `@spinajs/tenancy-orm`: `--tenant <id>`, `--all-tenants <reason>`), prints one line per placement and exits with 1 when one failed. With placements requested it refuses `--name`, `--connection` and `--fake` before the shared run, and `--dry-run` says that it lists the shared migrations only.
