---
"@spinajs/orm": minor
"@spinajs/orm-postgres": minor
"@spinajs/authz-orm": patch
"@spinajs/authz-rbac": patch
---

Row level security: under a principal with `ceiling.roles` (a token with roles, a role switch) a policy of `authz:rls` also applies the denies held by the sets the principal is a member of, as checks and lists do. The deny part of a policy reads the new setting `spina.deny_subject_keys`, filled from the optional `RlsSubjectKeys.denyKeys()`, and `spina.subject_keys` when that setting is not sent.

Regenerate the policies once, after this change and the one on `spina.role_ceiling`, which ships in the same release: run `spinajs authz:rls`, then, in one deployment step, the `DROP POLICY IF EXISTS` statements of the old `AuthzRls_*` migration and `migrate-up` with the new one (`docs/authz-rbac/02-database-storage.md`). Apply the migration before the first process of this version serves requests; a process of the older version gets the same rows from the new policies. Roll back in the reverse order: processes first, then policies.

`whereInSessionList(column, setting, fallback?)` of `@spinajs/orm` reads the `fallback` setting when `setting` is unset or empty.
