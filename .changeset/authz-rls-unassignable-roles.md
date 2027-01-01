---
"@spinajs/authz-rbac": patch
---

Row level security: a policy of `authz:rls` ignores a stored assignment its role does not admit (`assignable: false`, or a scope type outside the role's `scopeTypes`), for permits and denies, as checks do.

Regenerate the policies with `spinajs authz:rls` and replace them as `docs/authz-rbac/02-database-storage.md` describes, once after all the row level security changes of this release; policies in the database keep the earlier condition until then. After a change of `assignable` or `scopeTypes` in a role, regenerate them too: the role definitions are written into the policy.
