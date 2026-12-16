---
"@spinajs/idempotency": minor
"@spinajs/tenancy": minor
---

A record keeps the tenant it was claimed in (`__idempotency.Tenant`); `IdempotencyService.forgetTenant(tenant)` removes a tenant's records. New subpath `@spinajs/tenancy/idempotency`: `TenantIdempotencyPart` removes them when the tenant is deleted. A store of another package inherits `forgetTenant`, which rejects with `NotSupported`.

Upgrading: the migration `Idempotency_2026_12_02_00_00_00` adds the column `Tenant` to `__idempotency`. Run `migrate-up` before the new version serves. Records claimed before it name no tenant and stay until their TTL.
