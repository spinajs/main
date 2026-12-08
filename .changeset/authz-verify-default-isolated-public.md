---
'@spinajs/authz-verify': patch
---

The default `isolated('tenant')` that `authz:verify` adds for a policy with `setsWithin: ['tenant']` is now `isolated('tenant', { except: ['public'] })`. Since the RBAC role relations admit `<type>:*`, every tenant role was a counterexample of the default, so it failed for practically every tenancy app and could not tell a set that crosses tenants from a deliberate grant to everyone. A grant to `user:*` reaches every principal by definition; `never(public, P)` checks those. The output lists the default as `isolated(tenant, except public)`.
