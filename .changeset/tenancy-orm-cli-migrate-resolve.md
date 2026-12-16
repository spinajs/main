---
"@spinajs/tenancy-orm": minor
---

CLI command `tenant:migrate-resolve <id> <migration> (--applied | --rolled-back)`: records the outcome of a FAILED migration in one tenant's schema through `DefaultTenantLifecycle.resolveMigration()`, as `migrate-resolve` does for a shared one.
