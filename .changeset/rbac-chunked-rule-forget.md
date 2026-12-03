---
"@spinajs/authz-rbac": patch
---

`DbRuleStore.forgetScope` deletes the rules of the scope, and their `authz_rule_subject` rows, in statements of at most 500 rules, or of `db.WriteCapture.MaxRows` when that is lower, instead of one statement of each per call. A scope with more rules than the limit is no longer refused once row history tracks `authz_rule`, and the `IN` list of the subject-row delete stays within the bind limits of every driver. The result, the version bump and the changelog entries do not change.
