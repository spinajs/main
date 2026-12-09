---
"@spinajs/manifest": minor
"@spinajs/compiler": minor
---

`spinajs build` writes `tenancy.reaches`: for each entry point, the queries on tenant models it reaches outside every tenant scope and the escapes across tenants it reaches, with the call path. `spinajs doctor` reports TEN010 (an entry point with no tenant scope reaches such a query, which throws `TenantRequired`) and TEN011 (an entry point that runs in one tenant reaches an escape), judged against the tenancy each entry point has in the merged manifest.
