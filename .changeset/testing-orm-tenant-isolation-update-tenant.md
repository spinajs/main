---
"@spinajs/testing-orm": minor
---

`tenantIsolation()` runs `update-tenant` and `model-less-update-tenant`: inside tenant A they set the tenant column of A's rows to B by key, and the run fails when a row appears under B. A tenant layer that refuses writing the tenant column reports both kinds in `refused`.
