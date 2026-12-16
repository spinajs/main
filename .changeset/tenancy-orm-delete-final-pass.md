---
"@spinajs/tenancy-orm": minor
---

A deletion runs its final pass over the rows and every data part (`parts:verify`) only once `tenancy.lifecycle.drainMs` (15 minutes by default) has passed since the suspension, and reports `deleted` only after that pass came back clean; before, it stops with `TenantDeletionStopped` (step `drain`) and names the time to run it again; nothing resumes it, the tenant stays `deleting` until the deletion runs again. Work that runs longer than the drain can still write after `deleted` (see the docs); a production process with `drainMs: 0` logs a warning at its start.
