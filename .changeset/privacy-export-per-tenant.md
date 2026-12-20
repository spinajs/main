---
"@spinajs/privacy": minor
---

`export()` called across tenants answers for a global subject whose rows sit in schema-isolated tenant models: the rows of the tenant models come back per tenant in `tenants`, beside the global rows in `models`, with the tenants it could not visit in `notVisited`. A failed tenant fails the export.
