---
"@spinajs/orm": minor
"@spinajs/orm-postgres": minor
"@spinajs/authz-orm": patch
"@spinajs/authz-rbac": patch
---

Row level security: under a principal with `ceiling.roles` (a token with roles, a role switch) a policy of `authz:rls` also applies the denies held by the sets the principal is a member of, as checks and lists do. The deny part of a policy reads the new setting `spina.deny_subject_keys`, filled from the optional `RlsSubjectKeys.denyKeys()`, and `spina.subject_keys` when that setting is not sent.

Policies in the database keep the earlier condition until you run `spinajs authz:rls` and apply the migration it writes. The order does not matter: a process of an older version gets the same rows from the new policies as from the earlier ones.

`whereInSessionList(column, setting, fallback?)` of `@spinajs/orm` reads the `fallback` setting when `setting` is unset or empty.
