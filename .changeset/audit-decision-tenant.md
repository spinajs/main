---
"@spinajs/audit": minor
"@spinajs/authz": minor
"@spinajs/authz-orm": minor
"@spinajs/telemetry-otel": minor
---

Audit rows and authz decision records carry the tenant scope they were written in (`@spinajs/tenancy`): the tenant id, `*` across all tenants, nothing without a scope. `AmbientAuditContext.tenant()` and `DecisionRecord.tenant` read it from the shared request store; no package gains a dependency. `authz_decision_log` gets a nullable `tenant` column (migration `AuthzDecisionLogTenant_2026_11_26_00_00_00`); `OtelDecisionLog` sets `spina.tenant.id`. The tenant is not part of `inputsHash`.

Upgrading: an application that imports `@spinajs/authz-orm/audit` runs `npx spinajs migrate-up` once (the new migration is on the `authz-audit` connection); with `db.MigrationCheck: 'fail'`, the default, it refuses to boot until it has. Rows logged before keep a null `tenant` and read back without one; nothing else in the table changes. An `AuditContext` of the application's own that overrides `tenant()` keeps its answer.
