---
"@spinajs/workflow-http": minor
---

The instance routes check their permission at `$global`, or, with `@spinajs/tenancy/workflow` and in a request inside a tenant, at `tenant:<id>`. Before, a type-level check let a role held in one organisation, or a token limited to one, list and read every instance with its payload, and start, cancel and retry any of them. Such callers now get 403. Breaking: a role that grants `workflow:read`, `workflow:read-payload` or `workflow:manage` must be held at the global scope, or at the tenant it operates.

A role held at `tenant:acme` operates acme's instances in requests inside acme, and gets 403 inside every other tenant. A role held at the global scope works in every tenant the operator can enter. Across all tenants (`@AllTenants(reason)`) every route is checked at `$global`. With no tenant the signal route still checks `workflow:signal` on its type. Breaking inside a tenant: it is checked at the tenant too, so an approver whose role is held in a team needs `workflow:signal` at the tenant. Before, a role held in one tenant could signal the instances of another tenant its holder may enter.

Inside a tenant, `cancel`, `retry` and signals of an instance of no tenant answer 404 and change nothing. Before, they answered 404 or 202 and were carried out. For an instance of another tenant they answer 404 instead of 500. The `workflow:*` permissions declare the types `workflow` and `tenant`.
