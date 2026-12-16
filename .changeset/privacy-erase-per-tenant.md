---
"@spinajs/privacy": minor
---

`erase()` called across tenants erases a global subject whose rows sit in schema-isolated tenant models: it runs each visited tenant's part inside that tenant and the global part last, and reports them in `report.tenants`, with the tenants it did not visit in `report.notVisited`. `forgetAudit` replays such a report part by part. A global subject with rows in tenant models is now refused outside any tenant scope too, with the message that names `runAcrossTenants`. `PersonalDataScope` gains `placed()`, `eachTenant()` and `inTenant()`, with defaults for scopes that serve no tenants.

The `erased` event of a tenant part carries `subjectErased: false`; only the global part, told last, carries `true`.
