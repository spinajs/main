---
"@spinajs/authz-rbac": minor
---

`AssignmentHistoryContributor` and `RuleSplicer`, lane L's replay readers of `authz_assignment` and `authz_rule`, are removed. Assignments and stored rules replay from the history trail through `@spinajs/authz-replay/rbac`.
