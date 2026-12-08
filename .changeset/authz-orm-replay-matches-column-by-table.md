---
"@spinajs/authz-orm": patch
---

Decision replay still matches a logged relation column change to the policy's column source by class name first; when the names differ, it now also takes the change if both name the same column (resource type, table, column and relation). When two classes of one type declare the same relation column on one table, the policy IR keeps one class's source, and replay dropped the changes written through the other: a decision replayed before such a change read the column's current value.
