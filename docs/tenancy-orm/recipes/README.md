# tenancy-orm recipes

Task-first guides to `@spinajs/tenancy-orm`: tenant-scoped models, where tenant rows live, migrating tenant schemas and operator queries across tenants.

| Recipe | Use it when |
| --- | --- |
| [Confine a model's rows to the current tenant](01-confine-a-model-to-the-tenant.md) | Tenants share tables and no query may read or change another tenant's rows |
| [Choose where each tenant's rows live](02-choose-where-tenant-rows-live.md) | You decide between a shared table, row level security and a schema per tenant |
| [Migrate every tenant's schema](03-migrate-every-tenant-schema.md) | A deploy changes schema-mode tables, or a new tenant needs its schema |
| [Query every tenant as an operator](04-query-every-tenant-as-an-operator.md) | A report, cleanup or support tool reads or changes the rows of every tenant |
