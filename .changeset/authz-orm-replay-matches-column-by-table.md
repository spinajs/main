---
"@spinajs/authz-orm": patch
---

Decision replay now matches a logged relation column change to the policy's column source by resource type, table and column, not by class name. When two classes of one type declare the same relation column on one table, the policy IR keeps one class's source, and replay dropped the changes written through the other: a decision replayed before such a change read the column's current value.
