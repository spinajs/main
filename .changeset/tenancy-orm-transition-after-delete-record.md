---
"@spinajs/tenancy-orm": patch
---

`TenantStateService.transition(id, 'active')` from `suspended` is refused as `resume()` is when a deletion wrote its record after the move read the row: the record as read is a condition of the statement, the call fails with `ConcurrencyConflict`, the tenant stays `suspended` and the deletion goes on. Before, the tenant went `active` under a started deletion. A move from `suspended` to `active` that an export or a migration overtook fails with a retryable `ConcurrencyConflict`, and a lifecycle record written by hand in another JSON form is refused with `InvalidOperation`.
