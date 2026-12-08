---
"@spinajs/authz-orm": minor
---

`authz_audit` gains a nullable `subject` column (migration `AuthzAuditSubject_2026_12_03_00_00_00`, on the `authz-audit` connection): `DbDecisionAudit` stores there the principal an `explain` entry explained when another principal asked for it (`explain(req, { askedBy })` of `@spinajs/authz`). Until the migration has run, entries are still written without it. Run the migration before upgrading the http explain route.
