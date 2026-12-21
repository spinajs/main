---
"@spinajs/scheduler-http": patch
---

The scheduler routes check their permission at `$global`. Before, a type-level check let a role held in one organisation, or a token limited to one, list, run, cancel, pause and prune every schedule and run. Such callers now get 403. Breaking: a role that grants the `scheduler:*` permissions must be held at the global scope; assign it without a scope.

In a multi-tenant app this includes a role held at `tenant:<id>`: with `@spinajs/tenancy/scheduler` it worked on that tenant's own schedules and runs before, and gets 403 now. Assigned at the global scope instead, the role holds in every tenant the operator can enter, so assign it only to operators you trust in all of them.
