---
"@spinajs/orm": patch
"@spinajs/orm-postgres": patch
"@spinajs/authz-orm": minor
"@spinajs/authz-rbac": minor
---

Row level security: the policies of `authz:rls` count a permit only from a role that the principal may use, as checks and lists do: the roles of `ceiling.roles` (a token with roles, a role switch), for a token also without those of `authz.token.excludedRoles` and those the `TokenRolePolicy` drops. Denies are not narrowed. The session sends the new setting `spina.role_ceiling`, filled from the optional `RlsSubjectKeys.roles()`, only for a principal with such a limit.

Regenerate the policies once, after this change and the one on `spina.deny_subject_keys`, which ships in the same release: run `spinajs authz:rls`, then, in one deployment step, the `DROP POLICY IF EXISTS` statements of the old `AuthzRls_*` migration and `migrate-up` with the new one (`docs/authz-rbac/02-database-storage.md`). Apply the migration before the first process of this version serves requests; a process of the older version gets the same rows from the new policies. Roll back in the reverse order: processes first, then policies.

A process of an older version does not send the setting and gets the rows of every role the principal holds, as today, so the limit holds once every process runs this version.

`whereSessionSetting(setting, '')` of `@spinajs/orm` is also true for a setting that was never set on the connection.
