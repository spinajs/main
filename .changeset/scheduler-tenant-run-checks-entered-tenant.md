---
"@spinajs/scheduler": major
---

The body of a tenant's run starts only inside that tenant, as the tenant source (`ScheduleTenancy.visibility()`) sees the scope at the innermost `next()` of the hook chain. Before it fires or claims a tenant's run, the loop calls the hooks once around an empty body (`runId: ''`) and leaves the instance or run due when the body would start elsewhere: it does not run, no failure is counted, nothing is paused. A run that got past the claim fails its attempt with `InvalidOperation`. Before, a hook that let the run through without entering the tenant ran the body with no tenant scope.
