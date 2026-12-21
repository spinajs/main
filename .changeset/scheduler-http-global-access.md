---
"@spinajs/scheduler-http": minor
---

The scheduler routes check their permission at `$global`, or, with `@spinajs/tenancy/scheduler` and in a request inside a tenant, at `tenant:<id>`. Before, a type-level check let a role held in one organisation, or a token limited to one, list, run, cancel, pause and prune every schedule and run. Such callers now get 403. Breaking: a role that grants the `scheduler:*` permissions must be held at the global scope, or at the tenant it operates.

A role held at `tenant:acme` operates acme's instances and runs in requests inside acme, and gets 403 inside every other tenant. A role held at the global scope works in every tenant the operator can enter. Error groups, the event stream of a whole schedule and `prune` reach the runs of every tenant and always need the global scope. The `scheduler:*` permissions declare the types `scheduler` and `tenant`.
