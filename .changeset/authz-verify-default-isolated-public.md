---
'@spinajs/authz-verify': patch
---

The default `isolated('tenant')` that `authz:verify` adds for a policy with `setsWithin: ['tenant']` is now `isolated('tenant', { except: ['public'] })`. Since the RBAC role relations admit `<type>:*`, every tenant role was a counterexample of the default, so it failed for practically every tenancy app and could not tell a set that crosses tenants from a deliberate grant to everyone. A grant to `user:*` reaches every principal by definition. No assertion singles out such a grant inside a tenant (`never(public, P)` is violated for every permission an RBAC role grants); find those among the stored assignments. `public` also matches an anyone term, so a permission an ABAC permit to everyone reaches is reported as not decided (`AZV003`) by the default. An own `isolated('tenant', …)` lists `'public'` too. The output lists the default as `isolated(tenant, except public)`.
