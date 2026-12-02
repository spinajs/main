---
"@spinajs/authz-orm": patch
---

Two transactions inserting rows under one parent no longer deadlock on MySQL; a plain insert deletes ancestor rows of its new rows only when an untracked delete left some.
