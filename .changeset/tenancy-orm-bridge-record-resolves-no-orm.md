---
"@spinajs/tenancy-orm": patch
---

The background write of the lifecycle bridge record no longer resolves the Orm: it writes through an Orm that is already resolved, or waits for the next trigger. Before, a process that imported a bridge (`@spinajs/tenancy/workflow`) could boot an application Orm in a container whose app was gone, and the next `migrateTestDatabase()` there refused to run.
