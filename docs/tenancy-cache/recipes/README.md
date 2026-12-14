# tenancy-cache recipes

Task-first guides to `@spinajs/tenancy-cache`: per-tenant cache keys with one import, and invalidating the values of one tenant without touching the others.

| Recipe | Use it when |
| --- | --- |
| [Cache per tenant with one import](01-cache-per-tenant.md) | Cached values differ per tenant and must never be shared by mistake |
| [Invalidate one tenant's cached values](02-invalidate-one-tenant.md) | One tenant's change, or an operator, must drop that tenant's values and keep the others warm |
