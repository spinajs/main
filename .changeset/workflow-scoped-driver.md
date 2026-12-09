---
"@spinajs/workflow": minor
---

The workflow engine and service open their transactions on the workflow connection of the calling scope (`scopedWorkflowDriver()`), so in a schema-mode application where `db.Aliases.workflow` names the connection of the tenant's models, a transactional step's writes, its journal row and its fence commit in one transaction on the tenant's connection, the instance's status writes run there as separate statements, and `start`, `signal` and `retry` work inside a tenant. Claims, heartbeats and releases stay on the base connection. Nothing changes without a connection router.
