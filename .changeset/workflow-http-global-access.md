---
"@spinajs/workflow-http": patch
---

The instance routes check their permission at `$global`, except the signal route. Before, a type-level check let a role held in one organisation, or a token limited to one, list and read every instance with its payload, and start, cancel and retry any of them. Such callers now get 403. Breaking: a role that grants `workflow:read`, `workflow:read-payload` or `workflow:manage` must be held at the global scope; assign it without a scope. Signals are unchanged.

In a multi-tenant app this includes a role held at `tenant:<id>`: with `@spinajs/tenancy/workflow` it worked on that tenant's own instances before, and gets 403 now. Assigned at the global scope instead, the role holds in every tenant the operator can enter, so assign it only to operators you trust in all of them.
