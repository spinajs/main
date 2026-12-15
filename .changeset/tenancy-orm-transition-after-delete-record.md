---
"@spinajs/tenancy-orm": patch
---

`TenantStateService.transition(id, 'active')` from `suspended` is refused as `resume()` is when a deletion wrote its record after the move read the row: the record as read is a condition of the statement, the call fails with `ConcurrencyConflict`, the tenant stays `suspended` and the deletion goes on. Before, the tenant went `active` under a started deletion.
