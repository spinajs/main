---
"@spinajs/orm": patch
"@spinajs/orm-postgres": patch
"@spinajs/authz-orm": minor
"@spinajs/authz-rbac": minor
---

Row level security: the policies of `authz:rls` count a permit only from a role that the principal may use, as checks and lists do: the roles of `ceiling.roles` (a token with roles, a role switch), for a token also without those of `authz.token.excludedRoles` and those the `TokenRolePolicy` drops. Denies are not narrowed. The session sends the new setting `spina.role_ceiling`, filled from the optional `RlsSubjectKeys.roles()`, only for a principal with such a limit.

Run `spinajs authz:rls` and apply the migration it writes: policies in the database keep the earlier condition until then. A process of an older version does not send the setting. Under the new policies it gets the rows of every role the principal holds, the same rows as under the earlier policies, so the limit holds once every process runs this version.

`whereSessionSetting(setting, '')` of `@spinajs/orm` is also true for a setting that was never set on the connection.
