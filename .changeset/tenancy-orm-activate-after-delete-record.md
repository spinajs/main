---
"@spinajs/tenancy-orm": patch
---

`TenantStateService.transition(id, 'active')` from `provisioning` has the lifecycle record as read as a condition of its statement, as the move from `suspended` has: a deletion that takes over an abandoned provisioning after the move read the row makes it fail with `ConcurrencyConflict`, the tenant stays `provisioning` and the deletion goes on. Before, the tenant went `active` under a started deletion. A move from `provisioning` to `active` that a running lifecycle operation overtook fails with a retryable `ConcurrencyConflict`, and a lifecycle record written by hand in another JSON form is refused with `InvalidOperation`, as for a move from `suspended`.
