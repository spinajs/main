---
"@spinajs/authz-rbac": patch
---

`DbAssignmentStore` deletes the rows of `revokeWhere`, `revokeSubjects` and `forgetScope` in one statement per 500 rows instead of one statement per call, so with row history on the table one capture holds at most 500 rows, as a tuple removal does. When `db.WriteCapture.MaxRows` is set lower, each statement holds at most that many rows, so a revoke that works today is not refused once row history tracks the table. Results, version bumps and changelog entries do not change.
