---
"@spinajs/authz-orm": patch
"@spinajs/authz-rbac": patch
---

Row level security: under a principal with `ceiling.roles` (a token with roles, a role switch) a policy of `authz:rls` also applies the denies held by the sets the principal is a member of, as checks and lists do. The deny part of a policy reads the new setting `spina.deny_subject_keys`, filled from the optional `RlsSubjectKeys.denyKeys()`. Policies in the database keep the earlier condition until you run `spinajs authz:rls` and apply the migration it writes. Apply it after every process runs this version, because an older process does not send the new setting.
