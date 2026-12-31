---
"@spinajs/tenancy-http": major
---

Breaking: `GET /tenants` of `@spinajs/tenancy-http/admin` checks `limit`. It is a whole number from 1 to 100, and any other value answers 400. Before, `?limit=500`, `?limit=0` and `?limit=-5` all answered 100 tenants.

Migration: ask for at most 100 tenants, and send the last id of a page as `after` to read the next one:

- before: `GET /tenants?limit=500`
- after: `GET /tenants?limit=100`, then `GET /tenants?limit=100&after=<last id>`

`TenantAdminService.list(after, limit)` takes `limit` as given; code that calls the service itself passes a valid one.
