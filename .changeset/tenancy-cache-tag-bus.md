---
"@spinajs/tenancy-cache": minor
---

`@spinajs/tenancy-cache`: `TagBusTenantChangeBus` carries tenant changes over the tag bus of `@spinajs/cache` as `tenancy:registry:<id>`, so every process sharing the bus forgets the tenant; `tenantChangeTag(tenant?)` names the tag.
