---
"@spinajs/tenancy-orm": patch
---

A tenant connection that opens while the columns of schema-mode models are being refreshed no longer waits for that refresh, nor fails when it fails: known columns serve it. The check at each open that the tenant schema holds every schema-mode table is one catalog query instead of two queries per table.
