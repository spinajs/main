---
"@spinajs/tenancy-orm": patch
---

A deletion's first record write also needs the state it read under its lease. A resume or a move to `active` that commits between that read and the write now makes the deletion fail with "is active; suspend it first" and leaves no started deletion on the tenant. Before, the tenant stayed `active` with a failed delete record, and after a later suspension it could not be resumed. A move to another state by hand in that window makes the deletion fail with a retryable `ConcurrencyConflict` that names the move.
