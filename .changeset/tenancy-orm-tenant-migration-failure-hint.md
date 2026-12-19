---
"@spinajs/tenancy-orm": patch
---

A tenant whose schema holds a FAILED migration now reports, besides the ORM's message, the command that resolves it for that tenant: `spinajs tenant:migrate-resolve <id> <name> --applied | --rolled-back`. The ORM's own text points at `migrate-resolve`, which resolves the shared connection, not the tenant's schema.
