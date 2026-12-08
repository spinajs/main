---
"@spinajs/workflow": minor
"@spinajs/tenancy": minor
---

`@spinajs/workflow`: an instance records the tenant it was started in (`__workflow.Tenant`, migration `Workflow_2026_11_26_00_00_00`; existing instances have none). The port `WorkflowTenancy` names the tenant of a new instance, confines reads, decides who may signal, cancel, retry or restart an instance, and wraps every activation; the default `NoWorkflowTenancy` records no tenant, and its engine leaves every instance of a tenant to a process that can enter it.

`@spinajs/tenancy/workflow`: an instance started inside a tenant runs every activation, timer, signal and compensation in it, also after a restart. A signal, cancel, retry or restart of a tenant's instance from another tenant throws `TenantMismatch`, from no tenant scope `TenantRequired`; across all tenants it is allowed and logged with its reason. `get`, `details` and `list` show, inside a tenant, its instances; with no tenant scope, the instances of no tenant only; across all tenants, every instance.
