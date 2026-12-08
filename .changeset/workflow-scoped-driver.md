---
"@spinajs/workflow": minor
---

The workflow engine and service open their transactions on the workflow connection of the calling scope (`scopedWorkflowDriver()`), so in a schema-mode application a tenant's transactional steps, journal rows and status writes commit in one transaction on the tenant's connection, and `start`, `signal` and `retry` work inside a tenant. Claims, heartbeats and releases stay on the base connection. Nothing changes without a connection router.
