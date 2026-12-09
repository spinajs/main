---
"@spinajs/audit": minor
"@spinajs/audit-orm": minor
"@spinajs/orm-history": minor
"@spinajs/replay-orm": patch
---

Inside a tenant scope with `@spinajs/tenancy-orm` installed, the reads of a table trail (`of`, `since`, `byActor`, `byTrace`, `Model.audit()`, `row.audit()`, `auditOf()`, orm-history's `of`, `since`, `byActor`) answer the events written in that tenant, and `forget` blanks only those, instead of throwing `NotSupported`. New `AuditQuery.allScopes` and `HistoryQuery.allScopes`: a read that needs every scope's events; it stays refused inside a tenant. orm-history's `asOf`, `latest`, `latestBefore` and coverage, and replay-orm's history reads, ask for it.

On a shipping trail, `forget` inside a tenant blanks only that tenant's buffered events, and its erasure record blanks only that tenant's events when it reaches a queue consumer; an erasure recorded with no scope or across tenants still covers every tenant. Events erased while their delivery was in flight are redacted at a `TableAuditReader` destination by id, no longer by subject.
