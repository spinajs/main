---
"@spinajs/authz-rbac": major
---

`DbAssignmentStore` and `DbRuleStore` lose the methods that no command and no other package uses. `AuthzAdmin` and its commands (`assignment.setTags`, `assignment.revokeWhere`, `rule.delete` and the others) do not change.

| Removed | In its place |
| --- | --- |
| `DbAssignmentStore.setTags(id, tags, tx)`, `setExpiry(id, expiresAt, tx)` | `update(id, { tags, expiresAt }, actor, tx)` |
| `DbAssignmentStore.addTags`, `removeTags` | `AuthzAdmin.execute` with `assignment.addTags` or `assignment.removeTags` |
| `DbAssignmentStore.revokeWhere(filter, tx)` | `AuthzAdmin.execute` with `assignment.revokeWhere` |
| `DbAssignmentStore.list(q, at)` | `find({ ...q, at }, page)` |
| `DbRuleStore.list(q)` | `find(q, page)` |
| `DbRuleStore.remove(id, tx)` | `delete(id, tx)`; read the rule with `byId` first when you need it |
| `DbRuleStore.forgetScopeEntries(scope, tx)` | `forgetScope(scope, tx)`, which returns the deleted rules |
| the types `AssignmentFilter`, `AssignmentListQuery`, `RuleListQuery`, `RuleForgetResult`, `RuleSubjectRef` | `AssignmentQuery` and `Page` for the queries |

`list` without a page returned at most 1000 rows. `find` without a page returns every match, so pass a page where the result can be large.

`link.update` with a new expiry names its actor in the change log entries of the link's assignments. Until now these entries named the principal of the running request, or `unattended:unattended` outside one.
