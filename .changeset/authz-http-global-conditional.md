---
"@spinajs/authz-http": patch
---

`@Access` on `$global` passes only an unconditional allow. Before, a conditional allow passed too and its residual was dropped, so a relation grant (`owner`) or an ABAC condition held at `$global` opened every platform route, the tenancy-http admin routes included. Those callers now get 403 `needs_subject`. A route with `conditional: 'action'` still receives the residual. Breaking for a caller who reached such a route only through a conditional grant: give it an unconditional grant held at the global scope.

`POST /teams` of `@spinajs/teams-http` is such a route for a root team, whose resource is `$global` (without `@spinajs/tenancy-orm/teams`): a conditional `team:create` held at `$global` gets 403 now. The team service does not apply the condition, so the grant created any root team before.
