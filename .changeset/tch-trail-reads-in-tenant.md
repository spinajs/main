---
"@spinajs/audit": minor
"@spinajs/audit-orm": minor
"@spinajs/orm-history": minor
"@spinajs/replay-orm": patch
---

Inside a tenant scope with `@spinajs/tenancy-orm` installed, the reads of a table trail (`of`, `since`, `byActor`, `byTrace`, `Model.audit()`, `row.audit()`, `auditOf()`, orm-history's `of`, `since`, `byActor`) answer the events written in that tenant, and `forget` blanks only those, instead of throwing `NotSupported`. New `AuditQuery.allScopes` and `HistoryQuery.allScopes`: a read that needs every scope's events; it stays refused inside a tenant. orm-history's `asOf`, `latest`, `latestBefore` and coverage, and replay-orm's history reads, ask for it.
