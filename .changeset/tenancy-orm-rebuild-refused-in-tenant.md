---
"@spinajs/tenancy-orm": minor
---

`authz:ancestors-rebuild` and `authz:ancestors-verify` are refused with `--tenant <id>`: inside one tenant they would read that tenant's rows only and take every other tenant's links for stale. The check is a `CliCommandHook` loaded from the new `lib/authz/cli` folder of `system.dirs.cli`; run both commands with `--all-tenants <reason>`. A rebuild started from code inside `runInTenant()` is not refused.
