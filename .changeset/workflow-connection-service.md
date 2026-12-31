---
"@spinajs/workflow": minor
"@spinajs/tenancy": patch
---

`deleteWorkflowTenantRows(tenant)` is replaced by the injectable class `WorkflowTenantRows` with the method `purge(tenant)`; it deletes the same rows.

What to do, only if you called the function from a 4.0 pre-release:

```ts
const rows = await DI.resolve(WorkflowTenantRows); // or @Autoinject(WorkflowTenantRows)
await rows.purge('acme');
```

When the alias `workflow` points at a connection that does not exist, `start()`, `signal()` and `retry()` throw `OrmConnectionMissing` instead of `InvalidOperation`.
