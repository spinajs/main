---
"@spinajs/authz": minor
"@spinajs/authz-orm": minor
---

New port `DecisionLogReader` in `@spinajs/authz`: `list({ from, to, limit, allowed?, principal?, permission?, domain?, afterId?, allScopes? })` pages the decision log by time in id order (at most 1000 records a page), `summary({ from, to, domain?, allScopes? })` counts allowed and denied records per permission. `@spinajs/authz-orm/audit` registers `DbDecisionLogReader`, which reads `authz_decision_log`. A read is confined to the tenant scope it runs in (through `@spinajs/tenancy-orm`); `allScopes: true` reads every tenant's records and is refused inside a tenant scope.
